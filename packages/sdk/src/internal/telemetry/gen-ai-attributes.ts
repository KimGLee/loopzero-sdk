/**
 * OpenTelemetry GenAI semantic convention attributes (`gen_ai.*`) for the `agent.send`,
 * `llm.call` and `tool.call` spans. They sit beside the SDK's own attribute names, which stay for
 * the dashboards that already read them.
 *
 * @internal
 */

/** Provider ids whose GenAI provider name differs from the id. */
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  bedrock: "aws.bedrock",
  vertex: "gcp.vertex_ai",
  vertex_anthropic: "gcp.vertex_ai",
  vertex_gemini: "gcp.vertex_ai",
};

/** The GenAI name of the provider a run went to (`aws.bedrock` for `bedrock`). */
export function genAiProviderName(provider: string): string {
  return PROVIDER_NAMES[provider] ?? provider;
}

/** What a model call is: the operation, the model asked for and the provider. */
export function genAiModelAttributes(
  operation: "chat" | "invoke_agent",
  modelId: string | undefined,
  provider: string,
): Record<string, string> {
  return {
    "gen_ai.operation.name": operation,
    "gen_ai.request.model": modelId ?? "auto",
    "gen_ai.provider.name": genAiProviderName(provider),
  };
}

/** Token counts in the GenAI names. */
export function genAiUsageAttributes(
  inputTokens: number,
  outputTokens: number,
): Record<string, number> {
  return { "gen_ai.usage.input_tokens": inputTokens, "gen_ai.usage.output_tokens": outputTokens };
}

/** A tool execution: the operation, the tool's name and the model's call id. */
export function genAiToolAttributes(toolName: string, callId: string): Record<string, string> {
  return {
    "gen_ai.operation.name": "execute_tool",
    "gen_ai.tool.name": toolName,
    "gen_ai.tool.call.id": callId,
  };
}
