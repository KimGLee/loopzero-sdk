import { afterEach, expect, it, vi } from "vitest";

import { isTransientError } from "../../src/errors.js";
import { BedrockAnthropicClient } from "../../src/internal/llm/bedrock-anthropic.js";
import { ResponsesApiClient } from "../../src/internal/llm/responses.js";
import type { LlmClient, LlmRequest } from "../../src/internal/llm/types.js";
import { VertexAnthropicClient } from "../../src/internal/llm/vertex-anthropic.js";

afterEach(() => vi.unstubAllEnvs());

const request: LlmRequest = {
  model: "some-model",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
};

const refused = (async () => {
  throw Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), { code: "ECONNREFUSED" }),
  });
}) as unknown as typeof fetch;

async function firstError(client: LlmClient): Promise<unknown> {
  try {
    for await (const _ of client.stream(request, new AbortController().signal)) void _;
  } catch (err) {
    return err;
  }
  return undefined;
}

it.each([
  ["bedrock", () => new BedrockAnthropicClient({ fetch: refused })],
  [
    "vertex",
    () =>
      new VertexAnthropicClient({
        projectId: "p",
        location: "us-east5",
        apiKey: "token",
        fetch: refused,
      }),
  ],
  ["responses", () => new ResponsesApiClient({ apiKey: "sk-test", fetch: refused })],
])("a refused connection to %s is a transient NetworkError", async (_name, make) => {
  vi.stubEnv("AWS_BEARER_TOKEN_BEDROCK", "tok123");
  vi.stubEnv("GOOGLE_CLOUD_PROJECT", "project");
  vi.stubEnv("VERTEX_ACCESS_TOKEN", "token");

  const error = await firstError(make());

  expect(error).toMatchObject({ name: "NetworkError", code: "transport_failure" });
  expect(isTransientError(error)).toBe(true);
});
