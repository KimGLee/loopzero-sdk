/**
 * The Chat Completions request body: messages, sampling, reasoning, tools, response format,
 * logprobs and service tier, each in the wire shape the target provider accepts.
 *
 * Internal module, not part of the public API.
 */

import { collapseSystemText } from "./finish.js";
import { applyLogprobsRequest } from "./openai-logprobs.js";
import { type OpenAIMessageEncoding, toOpenAIMessages } from "./openai-messages.js";
import { encodeOpenRouterSystemContent } from "./openrouter-system.js";
import { chatCompletionsServiceTier } from "./service-tier.js";
import { describeMcpResultImages } from "./tool-result-content.js";
import type { LlmRequest } from "./types.js";

/**
 * issue #47 / F-domain-1: encode the reasoning request in the shape the target provider accepts.
 * Native OpenAI Chat Completions rejects unknown body params and expects the top-level
 * `reasoning_effort` string; OpenRouter (and OpenAI-compatible passthroughs) use the unified
 * `reasoning: { effort }` object. `stream()` always passes the resolved provider id, so a native
 * OpenAI request never 400s on the OpenRouter shape. When `providerName` is unspecified (test seam),
 * the unified object is used — the broader-compatibility default.
 */
function applyReasoningRequest(
  body: Record<string, unknown>,
  effort: string,
  providerName: string | undefined,
): void {
  if (providerName === "openai") {
    body.reasoning_effort = effort;
    return;
  }
  body.reasoning = { effort };
}

/**
 * Encode the `tools` array + per-request `tool_choice` gate (step-cap force-close). `tool_choice`
 * is meaningful only alongside `tools`, so both are emitted together (or neither). `"none"` advertises
 * the tools but forbids calling them — forcing a text answer from an agent whose tools are registered.
 */
function applyToolsRequest(body: Record<string, unknown>, request: LlmRequest): void {
  if (request.tools === undefined || request.tools.length === 0) return;
  body.tools = request.tools.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
  }));
  if (request.toolChoice !== undefined) body.tool_choice = request.toolChoice;
}

export function buildOpenAIBody(
  request: LlmRequest,
  providerName?: string,
  encoding: OpenAIMessageEncoding = {},
): Record<string, unknown> {
  const messages: Array<Record<string, unknown>> = [];
  const systemParts =
    providerName === "openrouter" ? encodeOpenRouterSystemContent(request.system) : undefined;
  const systemText = openAISystemText(request.system);
  if (systemParts !== undefined) messages.push({ role: "system", content: systemParts });
  else if (systemText.length > 0) messages.push({ role: "system", content: systemText });
  for (const message of describeMcpResultImages(request.messages)) {
    for (const out of toOpenAIMessages(message, encoding)) messages.push(out);
  }
  const body: Record<string, unknown> = {
    model: request.model,
    stream: true,
    // D376: opt-in to OpenAI's final-chunk usage record (no-op for providers
    // that don't honor it; OpenRouter / OpenAI both respect it).
    stream_options: { include_usage: true },
    messages,
  };
  if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
  if (request.temperature !== undefined) body.temperature = request.temperature;
  // issue #47: reasoning request — only when an effort was requested. Provider-specific wire shape.
  if (request.reasoning?.effort !== undefined)
    applyReasoningRequest(body, request.reasoning.effort, providerName);
  applyToolsRequest(body, request);
  const responseFormat = encodeOpenAIResponseFormat(request.responseFormat);
  if (responseFormat !== undefined) body.response_format = responseFormat;
  applyLogprobsRequest(body, request.logprobs);
  applyServiceTierRequest(body, request, providerName);
  return body;
}

/**
 * Put the requested service tier on the body as `service_tier`, or throw `service_tier_unsupported`
 * for a provider with no such tier, which happens before anything is sent.
 */
function applyServiceTierRequest(
  body: Record<string, unknown>,
  request: LlmRequest,
  providerName: string | undefined,
): void {
  const serviceTier = chatCompletionsServiceTier(request.serviceTier, providerName ?? "openai");
  if (serviceTier !== undefined) body.service_tier = serviceTier;
}

/**
 * T3.5 follow-up — collapse `LlmRequest.system` to the OpenAI wire shape
 * (single string).
 *
 * @internal
 */
const openAISystemText = collapseSystemText;

/**
 * T3.6 — encode `LlmResponseFormat` into the OpenAI wire shape. The
 * structured-outputs path defaults `strict` to `true` (provider guarantees
 * the response matches the schema).
 *
 * @internal
 */
function encodeOpenAIResponseFormat(
  rf: LlmRequest["responseFormat"],
): Record<string, unknown> | undefined {
  if (rf === undefined) return undefined;
  if (rf.type === "json_object") return { type: "json_object" };
  return {
    type: "json_schema",
    json_schema: {
      name: rf.jsonSchema.name,
      schema: rf.jsonSchema.schema,
      strict: rf.jsonSchema.strict ?? true,
    },
  };
}
