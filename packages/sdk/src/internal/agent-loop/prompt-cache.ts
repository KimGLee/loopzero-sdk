/**
 * `SendOptions.promptCache`: checked at the boundary and resolved to the defaults the Anthropic
 * wire reads (`internal/llm/anthropic-prompt-cache.ts`).
 */
import { ConfigurationError } from "../../errors.js";
import type { PromptCacheOptions } from "../../types/run.js";
import type { LlmRequest } from "../llm/types.js";

const TTLS = ["5m", "1h"] as const;
const SCOPES = ["conversation", "system"] as const;

/**
 * Fail fast on an option the wire could not send.
 *
 * @throws ConfigurationError with code `invalid_prompt_cache` for an unknown `ttl` or `scope`.
 */
export function validatePromptCache(options: PromptCacheOptions | undefined): void {
  if (options === undefined) return;
  const ttl: unknown = options.ttl;
  if (ttl !== undefined && !TTLS.includes(ttl as (typeof TTLS)[number])) {
    throw invalid(`ttl must be one of ${TTLS.join(", ")}, got ${String(ttl)}`);
  }
  const scope: unknown = options.scope;
  if (scope !== undefined && !SCOPES.includes(scope as (typeof SCOPES)[number])) {
    throw invalid(`scope must be one of ${SCOPES.join(", ")}, got ${String(scope)}`);
  }
}

/** The request field for a send's option: defaults applied, absent when the send set none. */
export function promptCacheRequest(
  options: PromptCacheOptions | undefined,
): Pick<LlmRequest, "promptCache"> {
  if (options === undefined) return {};
  return { promptCache: { ttl: options.ttl ?? "5m", scope: options.scope ?? "conversation" } };
}

function invalid(detail: string): ConfigurationError {
  return new ConfigurationError(`SendOptions.promptCache.${detail}`, {
    code: "invalid_prompt_cache",
  });
}
