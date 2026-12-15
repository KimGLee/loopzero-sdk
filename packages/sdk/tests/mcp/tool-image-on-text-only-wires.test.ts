/**
 * An MCP tool may answer with an image on a provider that takes tool results as text only (#38). The
 * server picks the content, so the request carries the text parts and a line naming the image.
 */
import { describe, expect, it } from "vitest";

import { OllamaNativeClient } from "../../src/internal/llm/ollama-native.js";
import { buildOpenAIBody } from "../../src/internal/llm/openai-request-body.js";
import { buildResponsesBody } from "../../src/internal/llm/responses.js";
import type { LlmRequest } from "../../src/internal/llm/types.js";

const IMAGE_DATA = "aGk=";

/** A history in which `toolName` was called and answered with text and an image. */
function historyOf(toolName: string): LlmRequest {
  return {
    model: "stub",
    messages: [
      { role: "user", content: [{ type: "text", text: "look at the page" }] },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "call_0", name: toolName, input: {} }],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            toolUseId: "call_0",
            content: [
              { type: "text", text: "### Page" },
              {
                type: "image",
                source: { type: "base64", media_type: "image/png", data: IMAGE_DATA },
              },
            ],
          },
        ],
      },
    ],
  } as LlmRequest;
}

/** The body the Ollama client posts for `request`. */
async function ollamaBody(request: LlmRequest): Promise<unknown> {
  let posted: unknown;
  const client = new OllamaNativeClient({
    fetch: async (_url, init) => {
      posted = JSON.parse(String(init?.body));
      return new Response('{"message":{"role":"assistant","content":"ok"},"done":true}\n');
    },
  });
  for await (const _event of client.stream(request, new AbortController().signal)) {
    // Drained so the request is sent.
  }
  return posted;
}

const wires: [string, (request: LlmRequest) => Promise<unknown>][] = [
  ["chat completions", async (request) => buildOpenAIBody(request)],
  ["responses", async (request) => buildResponsesBody(request)],
  ["ollama", ollamaBody],
];

describe.each(wires)("an image in a tool result on the %s wire", (_wire, bodyFor) => {
  it("sends the text of an MCP result and names the image that was left out", async () => {
    const body = JSON.stringify(await bodyFor(historyOf("mcp_browser_snapshot")));

    expect(body).toContain("### Page");
    expect(body).toContain("[image result (image/png) not forwarded to the model]");
    expect(body).not.toContain(IMAGE_DATA);
  });

  it("still refuses an image a custom tool returned", async () => {
    await expect(bodyFor(historyOf("read_chart"))).rejects.toThrow(
      /does not support image content in tool results/,
    );
  });
});
