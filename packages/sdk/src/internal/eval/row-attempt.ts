/**
 * One row's attempts under `EvalOptions.itemTimeoutMs` and `maxRetries`: send, wait within the
 * timeout, cancel a run that ran out of time, and send again while retries remain.
 *
 * Internal module, not part of the public API.
 */

import type { SDKAgent } from "../../types/agent.js";
import type { BatchOptions } from "../../types/batch.js";
import type { DatasetEntry, ScoredToolCall } from "../../types/eval.js";
import type { Run, RunResult } from "../../types/run.js";
import { getAgentFacade } from "../runtime/registry/agent-factory-registry.js";
import { collectToolCalls } from "../scorers/tool-calls.js";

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
};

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
async function timedOut(run: Run, timeoutMs: number): Promise<AttemptOutcome> {
  const errorMsg = `item timed out after ${timeoutMs}ms`;
  try {
    await run.cancel();
    return { output: "", errorMsg, toolCalls: [] };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { output: "", errorMsg: `${errorMsg} (cancel failed: ${reason})`, toolCalls: [] };
  }
}

/** One send of the row's input, within the policy's timeout. */
async function attemptAgent(
  spec: AgentSpec,
  entry: DatasetEntry,
  timeoutMs: number | undefined,
): Promise<AttemptOutcome> {
  let owned: SDKAgent | undefined;
  try {
    const agent = isAgentInstance(spec) ? spec : await spec(entry);
    if (ownedAgentFactories.has(spec)) owned = agent;
    const run = await agent.send(entry.input);
    const collecting = collectToolCalls(run);
    const result = await waitWithin(run, timeoutMs);
    // A timed-out run's event stream ends when the cancel aborts it; its calls are not awaited.
    if (result === "timeout") return await timedOut(run, timeoutMs as number);
    const toolCalls = await collecting;
    if (result.status === "finished") return { output: result.result ?? "", toolCalls };
    return { output: "", errorMsg: result.error?.message ?? `run ${result.status}`, toolCalls };
  } catch (err) {
    return {
      output: "",
      errorMsg: err instanceof Error ? err.message : String(err),
      toolCalls: [],
    };
  } finally {
    await owned?.dispose();
  }
}

/** Send the row, again while it errors and retries remain; the last attempt is the row's. */
export async function executeAgent(
  spec: AgentSpec,
  entry: DatasetEntry,
  policy: RowPolicy,
): Promise<AttemptOutcome> {
  let outcome = await attemptAgent(spec, entry, policy.timeoutMs);
  for (let retry = 0; retry < policy.maxRetries && outcome.errorMsg !== undefined; retry += 1) {
    outcome = await attemptAgent(spec, entry, policy.timeoutMs);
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
