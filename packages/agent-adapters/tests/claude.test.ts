import type { Options, Query, query, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ClaudeAgentToolOptions, createClaudeAgentTool } from "../src/claude.js";

type Turn = (
  prompt: string,
  options: Options,
) => Promise<Partial<SDKResultMessage>> | Partial<SDKResultMessage>;

/** `query` of the Claude Agent SDK: one result message per call, in the session it was resumed in. */
function fakeClaude(turn: Turn = (prompt) => ({ result: `did: ${prompt}` })) {
  const calls: Options[] = [];
  const fake: typeof query = ({ prompt, options = {} }) => {
    calls.push(options);
    async function* messages() {
      const answer = await turn(String(prompt), options);
      const session_id = options.resume ?? `session-${calls.length}`;
      const result = { type: "result", subtype: "success", is_error: false, session_id, ...answer };
      yield result as SDKResultMessage;
    }
    return messages() as unknown as Query;
  };
  return { calls, query: fake };
}

const create = (config: Partial<ClaudeAgentToolOptions>) =>
  createClaudeAgentTool({
    name: "coder",
    description: "Writes code.",
    onPermissionRequest: () => true,
    ...config,
  });

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "key-of-the-test");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createClaudeAgentTool", () => {
  it("claude agent tool resumes the same session on the second call", async () => {
    const claude = fakeClaude();
    const tool = create({ query: claude.query });

    expect(await tool.handler({ prompt: "one" }, { threadId: "ana" })).toBe("did: one");
    await tool.handler({ prompt: "two" }, { threadId: "ana" });
    await tool.handler({ prompt: "three" }, { threadId: "bia" });
    await tool.handler({ prompt: "four" });

    expect(claude.calls.map((options) => options.resume)).toEqual([
      undefined,
      "session-1",
      undefined,
      undefined,
    ]);
  });

  it("runs the calls of one conversation one at a time", async () => {
    let running = 0;
    const seen: number[] = [];
    const claude = fakeClaude(async () => {
      running += 1;
      seen.push(running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return { result: "ok" };
    });
    const tool = create({ query: claude.query });

    await Promise.all([1, 2, 3].map(() => tool.handler({ prompt: "x" }, { threadId: "ana" })));

    expect(seen).toEqual([1, 1, 1]);
    expect(claude.calls.map((options) => options.resume)).toEqual([
      undefined,
      "session-1",
      "session-1",
    ]);
  });

  it("starts over on every call when resume is false", async () => {
    const claude = fakeClaude();
    const tool = create({ query: claude.query, resume: false });

    await tool.handler({ prompt: "one" }, { threadId: "ana" });
    await tool.handler({ prompt: "two" }, { threadId: "ana" });

    expect(claude.calls.map((o) => [o.resume, o.persistSession])).toEqual([
      [undefined, false],
      [undefined, false],
    ]);
  });

  it("forgets a session Claude no longer has", async () => {
    const claude = fakeClaude((_prompt, { resume }) => {
      if (resume === "old") throw new Error("No conversation found with session ID: old");
      return { result: "fresh" };
    });
    const ids = new Map([["ana", "old"]]);
    const resume = {
      get: (id: string) => ids.get(id),
      set: (id: string, session: string) => void ids.set(id, session),
      delete: (id: string) => void ids.delete(id),
    };
    const tool = create({ query: claude.query, resume });

    const first = Promise.resolve(tool.handler({ prompt: "x" }, { threadId: "ana" }));
    await expect(first).rejects.toThrow("No conversation found");
    expect(await tool.handler({ prompt: "x" }, { threadId: "ana" })).toBe("fresh");
  });

  it("cannot be created without onPermissionRequest or without a key", () => {
    const withoutHandler = { onPermissionRequest: undefined as never };
    expect(() => create(withoutHandler)).toThrow(
      expect.objectContaining({ code: "permission_handler_required" }),
    );

    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "a-login");
    expect(() => create({})).toThrow(
      expect.objectContaining({ code: "anthropic_api_key_missing" }),
    );
  });

  it("gives the process the key and no login, and reads no settings file", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "a-login");
    const claude = fakeClaude();
    await create({ query: claude.query, apiKey: "mine" }).handler({ prompt: "x" });

    const [options] = claude.calls;
    expect(options?.settingSources).toEqual([]);
    expect(options?.env?.ANTHROPIC_API_KEY).toBe("mine");
    expect(options?.env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
  });

  it("asks about each tool, refuses when the answer fails, and cannot be told to skip", async () => {
    const answers: unknown[] = [];
    const ask = vi
      .fn<ClaudeAgentToolOptions["onPermissionRequest"]>()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({ allow: false, message: "not on a Friday" })
      .mockRejectedValueOnce(new Error("nobody answered"));
    const claude = fakeClaude(async (_prompt, { canUseTool }) => {
      for (let i = 0; i < 3; i++) {
        const context = { signal: new AbortController().signal, toolUseID: "t", requestId: "r" };
        answers.push(await canUseTool?.("Bash", { command: "ls" }, context));
      }
      return { result: "ok" };
    });
    const options = { allowDangerouslySkipPermissions: true } as ClaudeAgentToolOptions["options"];
    const tool = create({ query: claude.query, onPermissionRequest: ask, options });
    await tool.handler({ prompt: "x" }, { threadId: "ana" });

    expect(answers).toEqual([
      { behavior: "allow", updatedInput: { command: "ls" } },
      { behavior: "deny", message: "not on a Friday" },
      { behavior: "deny", message: "The permission request failed: nobody answered" },
    ]);
    expect(ask.mock.calls[0]?.[0]).toMatchObject({ toolName: "Bash", threadId: "ana" });
    expect(claude.calls[0]?.allowDangerouslySkipPermissions).toBe(false);
  });

  it("reports a run that stopped early, and continues its session afterwards", async () => {
    const claude = fakeClaude(() => ({ subtype: "error_max_turns", errors: ["Reached 3 turns"] }));
    const tool = create({ query: claude.query });

    const first = Promise.resolve(tool.handler({ prompt: "x" }, { threadId: "ana" }));
    await expect(first).rejects.toMatchObject({
      code: "error_max_turns",
      message: "The agent stopped: Reached 3 turns",
    });
    await Promise.resolve(tool.handler({ prompt: "x" }, { threadId: "ana" })).catch(() => {});
    expect(claude.calls[1]?.resume).toBe("session-1");
  });

  it("stops Claude when the run that called it is cancelled", async () => {
    const cancel = new AbortController();
    const claude = fakeClaude((_prompt, { abortController }) => {
      cancel.abort(new Error("the user left"));
      abortController?.signal.throwIfAborted();
      return { result: "too late" };
    });
    const tool = create({ query: claude.query });

    const call = Promise.resolve(tool.handler({ prompt: "x" }, { signal: cancel.signal }));
    await expect(call).rejects.toThrow("the user left");
  });
});
