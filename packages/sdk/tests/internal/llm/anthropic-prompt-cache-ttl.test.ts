/** `LlmRequest.promptCache` marks the latest message and the tools on the Anthropic wire, with a TTL. */
import { describe, expect, it } from "vitest";

import { buildAnthropicCommonBody } from "../../../src/internal/llm/anthropic-shared.js";
import { buildOpenAIBody } from "../../../src/internal/llm/openai-request-body.js";
import type { LlmRequest } from "../../../src/internal/llm/types.js";

const tool = (name: string) => ({
  name,
  description: `${name} tool`,
  inputSchema: { type: "object" },
});

function request(overrides: Partial<LlmRequest> = {}): LlmRequest {
  return {
    model: "claude-sonnet-4-6",
    system: [{ text: "Stable instructions.", cacheable: true }],
    messages: [
      { role: "user", content: [{ type: "text", text: "first question" }] },
      { role: "assistant", content: [{ type: "text", text: "first answer" }] },
      { role: "user", content: [{ type: "text", text: "second question" }] },
    ],
    ...overrides,
  };
}

/** Every `cache_control` in the body, in render order (tools, system, messages). */
function marks(body: Record<string, unknown>): unknown[] {
  const rendered = ["tools", "system", "messages"].map((key) => JSON.stringify(body[key] ?? null));
  return [...rendered.join("").matchAll(/"cache_control":(\{[^}]*\})/g)].map((m) =>
    JSON.parse(m[1] as string),
  );
}

describe("Anthropic prompt cache with a TTL", () => {
  it("anthropic request marks the latest message with an ephemeral cache control", () => {
    const body = buildAnthropicCommonBody(
      request({ promptCache: { ttl: "5m", scope: "conversation" } }),
    );

    const last = body.messages.at(-1) as { content: Array<Record<string, unknown>> };
    expect(last.content.at(-1)?.cache_control).toEqual({ type: "ephemeral" });
    const first = body.messages[0] as { content: Array<Record<string, unknown>> };
    expect(first.content[0]?.cache_control).toBeUndefined();
  });

  it("puts the 1h TTL on every mark it writes", () => {
    const body = buildAnthropicCommonBody(
      request({ tools: [tool("search")], promptCache: { ttl: "1h", scope: "conversation" } }),
    );

    expect(marks(body)).toEqual([
      { type: "ephemeral", ttl: "1h" },
      { type: "ephemeral", ttl: "1h" },
      { type: "ephemeral", ttl: "1h" },
    ]);
  });

  it("marks the last tool and leaves the messages alone at system scope", () => {
    const body = buildAnthropicCommonBody(
      request({ tools: [tool("a"), tool("b")], promptCache: { ttl: "5m", scope: "system" } }),
    );

    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools[0]?.cache_control).toBeUndefined();
    expect(tools[1]?.cache_control).toEqual({ type: "ephemeral" });
    expect(JSON.stringify(body.messages)).not.toContain("cache_control");
  });

  it("never writes more than 4 cache controls with tools and system marked", () => {
    const body = buildAnthropicCommonBody(
      request({
        tools: [tool("a"), tool("b")],
        system: [
          { text: "one", cacheable: true },
          { text: "two", cacheable: true },
          { text: "three", cacheable: true },
          { text: "four", cacheable: true },
        ],
        promptCache: { ttl: "5m", scope: "conversation" },
      }),
    );

    expect(marks(body)).toHaveLength(4);
    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools[1]?.cache_control).toBeDefined();
    const system = body.system as unknown as Array<Record<string, unknown>>;
    expect(system[3]?.cache_control).toBeDefined();
    const last = body.messages.at(-1) as { content: Array<Record<string, unknown>> };
    expect(last.content.at(-1)?.cache_control).toBeDefined();
  });

  it("skips a trailing thinking block, which cannot carry a cache control", () => {
    const body = buildAnthropicCommonBody(
      request({
        messages: [
          { role: "user", content: [{ type: "text", text: "q" }] },
          {
            role: "assistant",
            content: [
              { type: "text", text: "a" },
              { type: "thinking", text: "t", signature: "sig" },
            ],
          },
        ],
        promptCache: { ttl: "5m", scope: "conversation" },
      }),
    );

    const last = body.messages.at(-1) as { content: Array<Record<string, unknown>> };
    expect(last.content[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(last.content[1]?.cache_control).toBeUndefined();
  });

  it("leaves the request as it was without promptCache", () => {
    const body = buildAnthropicCommonBody(request({ tools: [tool("a")] }));

    expect(marks(body)).toEqual([{ type: "ephemeral" }]);
  });

  it("leaves the OpenAI-compatible body unchanged", () => {
    const plain = buildOpenAIBody(request({ tools: [tool("a")] }), "openrouter");
    const cached = buildOpenAIBody(
      request({ tools: [tool("a")], promptCache: { ttl: "1h", scope: "conversation" } }),
      "openrouter",
    );

    expect(cached).toEqual(plain);
  });
});
