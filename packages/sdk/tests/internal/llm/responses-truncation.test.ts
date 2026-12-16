/**
 * A Responses API stream that ends with neither a terminal event (`response.completed`,
 * `response.incomplete`) nor a `[DONE]` sentinel was cut off. It must throw a typed
 * `stream_truncated` NetworkError, as the Chat Completions and Anthropic transports do, instead of
 * returning the partial text as a finished answer.
 */
import { describe, expect, it } from "vitest";
import { NetworkError } from "../../../src/errors.js";
import { ResponsesApiClient } from "../../../src/internal/llm/responses.js";
import type { LlmFinish } from "../../../src/internal/llm/types.js";

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function runStream(frames: string[]): Promise<LlmFinish> {
  const client = new ResponsesApiClient({
    apiKey: "sk-test",
    fetch: async () => sseResponse(frames),
  });
  const gen = client.stream(
    { model: "gpt-4o-mini", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] },
    new AbortController().signal,
  );
  while (true) {
    const n = await gen.next();
    if (n.done === true) return n.value;
  }
}

const halfAnswer = 'data: {"type":"response.output_text.delta","delta":"half"}\n\n';

describe("Responses API truncation detection", () => {
  it("throws stream_truncated when the stream ends after a delta with no terminal event", async () => {
    const truncated = runStream([halfAnswer]);

    await expect(truncated).rejects.toBeInstanceOf(NetworkError);
    await expect(runStream([halfAnswer])).rejects.toMatchObject({ code: "stream_truncated" });
  });

  it("finishes when response.completed arrives", async () => {
    const finish = await runStream([
      halfAnswer,
      'data: {"type":"response.completed","response":{}}\n\n',
    ]);

    expect(finish).toMatchObject({ stopReason: "end_turn", text: "half" });
  });

  it("finishes when response.incomplete arrives", async () => {
    const finish = await runStream([
      halfAnswer,
      'data: {"type":"response.incomplete","response":{}}\n\n',
    ]);

    expect(finish).toMatchObject({ stopReason: "max_tokens", text: "half" });
  });

  it("finishes when the stream ends with [DONE]", async () => {
    const finish = await runStream([halfAnswer, "data: [DONE]\n\n"]);

    expect(finish.text).toBe("half");
  });
});
