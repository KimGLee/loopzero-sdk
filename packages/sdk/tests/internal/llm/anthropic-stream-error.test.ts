/**
 * An error the Messages API sends after the response headers, as an `error` SSE event
 * (`{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`). The client used to
 * skip the event as unknown and report the stream as truncated, so a failed login or an overload in
 * mid-stream reached the caller as a retryable `stream_truncated`.
 */

import { describe, expect, it } from "vitest";

import { AuthenticationError, NetworkError, RateLimitError } from "../../../src/errors.js";
import { AnthropicClient } from "../../../src/internal/llm/anthropic.js";

const frame = (event: Record<string, unknown>) =>
  `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`;

async function streamWithError(type: string, message: string): Promise<unknown> {
  const body =
    `: keepalive\n\n${frame({ type: "message_start", message: { usage: { input_tokens: 1 } } })}` +
    frame({ type: "error", error: { type, message } });
  const client = new AnthropicClient({
    apiKey: "unused",
    fetch: async () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
  });
  const request = { model: "any", messages: [{ role: "user" as const, content: [] }] };
  try {
    for await (const _ of client.stream(request, new AbortController().signal)) {
      // drain
    }
  } catch (error) {
    return error;
  }
  throw new Error("the stream ended without an error");
}

describe("an error event in an Anthropic stream", () => {
  it("an authentication error becomes AuthenticationError and keeps the provider's message", async () => {
    const error = await streamWithError("authentication_error", "Not logged in. Run `claude`.");

    expect(error).toBeInstanceOf(AuthenticationError);
    expect((error as Error).message).toContain("Not logged in. Run `claude`.");
  });

  it("a rate limit becomes RateLimitError", async () => {
    expect(await streamWithError("rate_limit_error", "Slow down")).toBeInstanceOf(RateLimitError);
  });

  it("an overload becomes a retryable NetworkError, not a truncated stream", async () => {
    const error = await streamWithError("overloaded_error", "Overloaded");

    expect(error).toBeInstanceOf(NetworkError);
    expect(error).toMatchObject({ code: "anthropic_server_error", isRetryable: true });
  });
});
