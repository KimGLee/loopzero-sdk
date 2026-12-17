/**
 * A tool call still waiting for a dispatch slot when the run is aborted must not start.
 *
 * Driven through the real `runAgentLoop` with one dispatch slot: the first tool aborts the run,
 * and the second tool, queued behind it in the same step, would run its side effect anyway if the
 * dispatcher only checked the signal after starting the tool.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { runAgentLoop } from "../../src/internal/agent-loop/loop.js";
import type { LlmClient, LlmEvent, LlmFinish } from "../../src/internal/llm/types.js";
import { HooksExecutor } from "../../src/internal/runtime/hooks/hooks-executor.js";
import type { CustomTool } from "../../src/types/agent.js";
import { removeTempDirRobustSync } from "../helpers/temp-workspace.js";

const CWD = mkdtempSync(join(tmpdir(), "loopzero-queued-abort-"));
afterAll(() => {
  removeTempDirRobustSync(CWD);
});

const USAGE = { inputTokens: 1, outputTokens: 1 };

/** A model that calls `first` and `second` in one step, then answers. */
const twoCallsThenAnswer: LlmClient = (() => {
  let step = 0;
  return {
    name: "scripted",
    async *stream(): AsyncGenerator<LlmEvent, LlmFinish, void> {
      step += 1;
      if (step > 1) {
        yield { type: "text_delta", text: "done" };
        return { stopReason: "end_turn", text: "done", toolCalls: [], ...USAGE };
      }
      return {
        stopReason: "tool_use",
        text: "",
        ...USAGE,
        toolCalls: [
          { type: "tool_use" as const, id: "call-1", name: "first", input: {} },
          { type: "tool_use" as const, id: "call-2", name: "second", input: {} },
        ],
      };
    },
  };
})();

describe("a queued tool call after the run is aborted", () => {
  it("does not start the queued tool", async () => {
    const controller = new AbortController();
    const started: string[] = [];
    const first: CustomTool = {
      name: "first",
      description: "Aborts the run",
      inputSchema: { type: "object" },
      handler: () => {
        started.push("first");
        controller.abort();
        return "aborted the run";
      },
    };
    const second: CustomTool = {
      name: "second",
      description: "Has a side effect",
      inputSchema: { type: "object" },
      handler: () => {
        started.push("second");
        return "side effect done";
      },
    };

    await runAgentLoop({
      agentId: "queued-abort-agent",
      runId: "queued-abort-run",
      model: { id: "stub-model" },
      userMessage: "go",
      llm: twoCallsThenAnswer,
      mcp: new Map(),
      hooks: new HooksExecutor(CWD),
      shellCwd: CWD,
      shellSandbox: false,
      customTools: [first, second],
      maxConcurrentTools: 1,
      signal: controller.signal,
    }).catch(() => undefined);

    expect(started).toEqual(["first"]);
  });
});
