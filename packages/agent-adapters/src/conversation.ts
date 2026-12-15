import type { CustomTool } from "loopzero-sdk";

type ToolCallContext = NonNullable<Parameters<CustomTool["handler"]>[1]>;

/** One call of the tool: what to ask the other agent, and for which conversation. */
export interface SubagentCall {
  readonly prompt: string;
  readonly threadId?: string;
  readonly signal?: AbortSignal;
}

/**
 * A tool that takes a prompt. Calls of one conversation run one at a time, because the other agent
 * continues a single session; calls of different conversations do not wait for each other.
 */
export function promptTool(
  { name, description }: Pick<CustomTool, "name" | "description">,
  ask: (call: SubagentCall) => Promise<string>,
): CustomTool {
  const last = new Map<string, Promise<unknown>>();
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: { prompt: { type: "string", description: "What the agent has to do." } },
      required: ["prompt"],
      additionalProperties: false,
    },
    handler({ prompt }, ctx: ToolCallContext = {}) {
      const { threadId, signal } = ctx;
      const call: SubagentCall = { prompt: String(prompt), threadId, signal };
      if (threadId === undefined) return ask(call);
      const turn = (last.get(threadId) ?? Promise.resolve()).then(() => {
        signal?.throwIfAborted();
        return ask(call);
      });
      const settled = turn.catch(() => undefined);
      last.set(threadId, settled);
      void settled.then(() => {
        if (last.get(threadId) === settled) last.delete(threadId);
      });
      return turn;
    },
  };
}

/** Keeps the most recent entries, so a long-lived server does not hold every conversation it had. */
export class RecentMap<Value> {
  private readonly entries = new Map<string, Value>();
  constructor(private readonly limit = 1_000) {}

  get(key: string): Value | undefined {
    const value = this.entries.get(key);
    if (value !== undefined) this.set(key, value);
    return value;
  }

  set(key: string, value: Value): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    const [oldest] = this.entries.keys();
    if (this.entries.size > this.limit && oldest !== undefined) this.entries.delete(oldest);
  }

  delete(key: string): void {
    this.entries.delete(key);
  }
}
