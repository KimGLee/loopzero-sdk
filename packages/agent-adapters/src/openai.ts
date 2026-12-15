/** `loopzero-agent-adapters/openai`: an OpenAI Agents SDK agent as a tool. */

import {
  type Agent,
  MemorySession,
  Runner,
  type RunResult,
  type RunToolApprovalItem,
  type Session,
} from "@openai/agents";
import type { CustomTool } from "loopzero-sdk";
import { promptTool, RecentMap, type SubagentCall } from "./conversation.js";
import { assertPermissionHandler, decide, type PermissionHandler } from "./permission.js";

export type { PermissionAnswer, PermissionHandler, PermissionRequest } from "./permission.js";

// The shapes below are the SDK's own, written out: naming its types here would make every consumer
// compile them, and they need a browser's.

/** An `Agent` of `@openai/agents`. */
export interface OpenAIAgent {
  readonly name: string;
  readonly instructions: unknown;
  readonly tools: readonly unknown[];
}

/** A `Runner` of `@openai/agents`. */
export interface OpenAIRunner {
  // biome-ignore lint/suspicious/noExplicitAny: the SDK overloads `run` over its own types
  run(agent: any, input: any, options?: any): Promise<any>;
}

/** A `Session` of `@openai/agents`. */
export interface OpenAISession {
  getSessionId(): Promise<string>;
  // biome-ignore lint/suspicious/noExplicitAny: an item is whatever the SDK stored
  getItems(limit?: number): Promise<any[]>;
  // biome-ignore lint/suspicious/noExplicitAny: as above
  addItems(items: any[]): Promise<void>;
  // biome-ignore lint/suspicious/noExplicitAny: as above
  popItem(): Promise<any>;
  clearSession(): Promise<void>;
}

/** Options of {@link createOpenAIAgentTool}. */
export interface OpenAIAgentToolOptions {
  readonly name: string;
  readonly description: string;
  /** The agent. Its model uses `OPENAI_API_KEY` unless the runner says otherwise. */
  readonly agent: OpenAIAgent;
  /** Decides on each tool of the agent declared with `needsApproval`. The others run without asking. */
  readonly onPermissionRequest: PermissionHandler;
  /** Runs the agent. Pass one to choose the model provider or the tracing. */
  readonly runner?: OpenAIRunner;
  readonly maxTurns?: number;
  /**
   * `false` starts over on every call. Omitted, a conversation is kept in memory; pass a function that
   * opens a session of your own to keep it elsewhere.
   */
  readonly session?: false | ((threadId: string) => OpenAISession | Promise<OpenAISession>);
}

// biome-ignore lint/suspicious/noExplicitAny: the SDK's own `run` is generic over Agent<any, any>
type AnyAgent = Agent<any, any>;

function argumentsOf(json: string | undefined): unknown {
  if (json === undefined) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return json;
  }
}

function asText(output: unknown): string {
  return typeof output === "string" ? output : JSON.stringify(output ?? null);
}

/** Opens the session of a conversation. A call outside any conversation has none. */
function sessionsOf({ session }: OpenAIAgentToolOptions) {
  const kept = new RecentMap<Session>();
  return async (threadId: string | undefined): Promise<Session | undefined> => {
    if (threadId === undefined || session === false) return undefined;
    if (session) return await session(threadId);
    const found = kept.get(threadId) ?? new MemorySession({ sessionId: threadId });
    kept.set(threadId, found);
    return found;
  };
}

/**
 * A tool that hands a task to an OpenAI Agents SDK agent and returns its final output, as JSON when
 * the agent has an output type. Within one conversation of your agent, each call continues the same
 * session.
 */
export function createOpenAIAgentTool(config: OpenAIAgentToolOptions): CustomTool {
  const { onPermissionRequest, maxTurns } = config;
  const agent = config.agent as AnyAgent;
  const runner = (config.runner ?? new Runner()) as Runner;
  assertPermissionHandler(onPermissionRequest, config.name);
  const open = sessionsOf(config);
  const limits = maxTurns === undefined ? {} : { maxTurns };

  const settle = async (
    item: RunToolApprovalItem,
    state: RunResult<undefined, AnyAgent>["state"],
    { threadId, signal }: SubagentCall,
  ): Promise<void> => {
    const toolName = item.name ?? "unknown";
    const input = argumentsOf(item.arguments);
    const verdict = await decide(onPermissionRequest, { toolName, input, threadId, signal });
    if (verdict.allow) state.approve(item);
    else state.reject(item, { message: verdict.message });
  };

  return promptTool(config, async (call) => {
    const { threadId, signal } = call;
    const options = { ...limits, session: await open(threadId), signal };
    let result = await runner.run(agent, call.prompt, options);
    while (result.interruptions.length > 0) {
      for (const item of result.interruptions) await settle(item, result.state, call);
      signal?.throwIfAborted();
      result = await runner.run(agent, result.state, options);
    }
    return asText(result.finalOutput);
  });
}
