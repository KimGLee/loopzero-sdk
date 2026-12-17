/**
 * Some OpenAI-compatible servers end a turn that carries native `tool_calls` with
 * `finish_reason: "stop"` instead of `"tool_calls"`. The agent loop dispatches tools only on a
 * `tool_use` stop reason, so the calls must decide the stop reason, not the label.
 */

import { describe, expect, it } from "vitest";
import { __testing__OpenAIStreamAccumulator } from "../../../src/internal/llm/openai.js";

function nativeToolCallChunk() {
  return {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              function: { name: "get_weather", arguments: '{"city":"Lima"}' },
            },
          ],
        },
      },
    ],
  };
}

describe("an OpenAI-compatible turn with native tool calls", () => {
  it("is a tool_use turn when the server says finish_reason stop", () => {
    const acc = new __testing__OpenAIStreamAccumulator(false);
    acc.consume(nativeToolCallChunk());
    acc.consume({ choices: [{ index: 0, finish_reason: "stop" }] });
    const finish = acc.finish();
    expect(finish.toolCalls.map((call) => call.name)).toEqual(["get_weather"]);
    expect(finish.stopReason).toBe("tool_use");
  });

  it("stays max_tokens when the output was cut off", () => {
    const acc = new __testing__OpenAIStreamAccumulator(false);
    acc.consume(nativeToolCallChunk());
    acc.consume({ choices: [{ index: 0, finish_reason: "length" }] });
    expect(acc.finish().stopReason).toBe("max_tokens");
  });

  it("stays end_turn when there are no tool calls", () => {
    const acc = new __testing__OpenAIStreamAccumulator(false);
    acc.consume({ choices: [{ index: 0, delta: { content: "hi" } }] });
    acc.consume({ choices: [{ index: 0, finish_reason: "stop" }] });
    expect(acc.finish().stopReason).toBe("end_turn");
  });
});
