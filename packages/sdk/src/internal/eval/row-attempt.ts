/**
 * One row's attempts under `EvalOptions.itemTimeoutMs` and `maxRetries`: send, wait within the
 * timeout, cancel a run that ran out of time, and send again while retries remain.
 *
 * Internal module, not part of the public API.
 */

import type { SDKAgent } from "../../types/agent.js";
import type { BatchOptions } from "../../types/batch.js";
import type { ConversationMessage, DatasetEntry, ScoredToolCall } from "../../types/eval.js";
import type { Run, RunResult } from "../../types/run.js";
import { getAgentFacade } from "../runtime/registry/agent-factory-registry.js";
import { collectToolCalls } from "../scorers/tool-calls.js";
import { addTokens, type RowTokens, tokensOf } from "./row-tokens.js";

export function isAgentInstance(value: unknown): value is SDKAgent {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { send?: unknown }).send === "function" &&
    typeof (value as { agentId?: unknown }).agentId === "string"
  );
}

/**
 * An Agent instance or a factory of one: what the manual loop sends to.
 */
export type AgentSpec = SDKAgent | ((entry: DatasetEntry) => SDKAgent | Promise<SDKAgent>);

/** `EvalOptions.itemTimeoutMs` and `maxRetries`, as each row's attempts apply them. */
export interface RowPolicy {
  readonly timeoutMs: number | undefined;
  readonly maxRetries: number;
}

/**
 * Agent factories this runner built from `AgentOptions` (a row policy routes them through the manual
 * loop). The agent each one returns belongs to the attempt, which disposes it.
 */
const ownedAgentFactories = new WeakSet<AgentSpec>();

export type AttemptOutcome = {
  output: string;
  errorMsg?: string;
  toolCalls: readonly ScoredToolCall[];
  conversation: readonly ConversationMessage[];
  /** What every message of the attempt used, a failed one included. */
  tokens: RowTokens;
};

/** What one message got back. */
type Reply = Omit<AttemptOutcome, "conversation" | "tokens"> & { tokens?: RowTokens };

/** `run.wait()`, or `"timeout"` once `timeoutMs` passes first. */
async function waitWithin(run: Run, timeoutMs: number | undefined): Promise<RunResult | "timeout"> {
  if (timeoutMs === undefined) return run.wait();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    return await Promise.race([run.wait(), elapsed]);
  } finally {
    clearTimeout(timer);
  }
}

/** Cancel a run that ran out of time; a cancel that fails is named in the row's error. */
async function timedOut(run: Run, timeoutMs: number): Promise<Reply> {
  const errorMsg = `item timed out after ${timeoutMs}ms`;
  try {
    await run.cancel();
    return { output: "", errorMsg, toolCalls: [] };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { output: "", errorMsg: `${errorMsg} (cancel failed: ${reason})`, toolCalls: [] };
  }
}

/** One message, answered within what is left of the policy's timeout. */
async function sendMessage(agent: SDKAgent, message: string, timeout: Timeout): Promise<Reply> {
  const run = await agent.send(message);
  const collecting = collectToolCalls(run);
  const left = timeout === undefined ? undefined : Math.max(0, timeout.deadline - Date.now());
  const result = await waitWithin(run, left);
  // A timed-out run's event stream ends when the cancel aborts it; its calls are not awaited.
  if (result === "timeout") return timedOut(run, timeout?.ms ?? 0);
  const toolCalls = await collecting;
  const tokens = tokensOf(result);
  if (result.status === "finished") return { output: result.result ?? "", toolCalls, tokens };
  const errorMsg = result.error?.message ?? `run ${result.status}`;
  return { output: "", errorMsg, toolCalls, tokens };
}

type Timeout = { readonly ms: number; readonly deadline: number } | undefined;

/** What was said and called so far; `attemptAgent` reports it even when a message throws. */
interface Progress {
  readonly conversation: ConversationMessage[];
  readonly toolCalls: ScoredToolCall[];
  tokens: RowTokens;
}

async function converse(
  agent: SDKAgent,
  messages: readonly string[],
  timeout: Timeout,
  progress: Progress,
): Promise<Reply> {
  const { conversation, toolCalls } = progress;
  let output = "";
  for (const message of messages) {
    conversation.push({ role: "user", text: message });
    const reply = await sendMessage(agent, message, timeout);
    toolCalls.push(...reply.toolCalls);
    progress.tokens = addTokens(progress.tokens, reply.tokens);
    if (reply.errorMsg !== undefined) return reply;
    output = reply.output;
    conversation.push({ role: "assistant", text: output });
  }
  return { output, toolCalls };
}

/** The row's messages in order, up to the first one that fails. */
async function attemptAgent(
  spec: AgentSpec,
  entry: DatasetEntry,
  timeoutMs: number | undefined,
): Promise<AttemptOutcome> {
  let owned: SDKAgent | undefined;
  const progress: Progress = { conversation: [], toolCalls: [], tokens: {} };
  try {
    const agent = isAgentInstance(spec) ? spec : await spec(entry);
    if (ownedAgentFactories.has(spec)) owned = agent;
    const timeout =
      timeoutMs === undefined ? undefined : { ms: timeoutMs, deadline: Date.now() + timeoutMs };
    const messages = [entry.input, ...(entry.followUps ?? [])];
    return { ...(await converse(agent, messages, timeout, progress)), ...progress };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return { output: "", errorMsg, ...progress };
  } finally {
    await owned?.dispose();
  }
}

/**
 * Send the row, again while it errors and retries remain; the last attempt is the row's, with the
 * tokens of all of them.
 */
export async function executeAgent(
  spec: AgentSpec,
  entry: DatasetEntry,
  policy: RowPolicy,
): Promise<AttemptOutcome> {
  let outcome = await attemptAgent(spec, entry, policy.timeoutMs);
  for (let retry = 0; retry < policy.maxRetries && outcome.errorMsg !== undefined; retry += 1) {
    const { tokens } = outcome;
    outcome = await attemptAgent(spec, entry, policy.timeoutMs);
    outcome.tokens = addTokens(tokens, outcome.tokens);
  }
  return outcome;
}

export function hasRowPolicy(policy: RowPolicy): boolean {
  return policy.timeoutMs !== undefined || policy.maxRetries > 0;
}

/**
 * `Agent.batch` has no per-row timeout or retry, so with a row policy `AgentOptions` take the manual
 * loop: a fresh agent per attempt, as the batch would build per row, disposed when the attempt ends.
 */
export function ownedFactoryFor(agentOptions: BatchOptions): AgentSpec {
  const factory: AgentSpec = () => getAgentFacade().create(agentOptions);
  ownedAgentFactories.add(factory);
  return factory;
}
