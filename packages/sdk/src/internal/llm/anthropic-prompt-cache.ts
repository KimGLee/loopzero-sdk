/**
 * `SendOptions.promptCache` on the Anthropic Messages wire: cache marks on the last tool and the
 * latest message, every mark with the requested TTL, never more than the API's 4.
 *
 * Internal module, not part of the public API.
 */

import type { LlmRequest } from "./types.js";

/** The API rejects a request with more cache breakpoints than this. */
const MAX_CACHE_MARKS = 4;

/** Block types the API refuses a `cache_control` on. */
const UNMARKABLE_BLOCKS = new Set(["thinking", "redacted_thinking"]);

type WireBlock = Record<string, unknown>;

interface CacheableBody {
  messages: Array<Record<string, unknown>>;
  system?: string | WireBlock[];
  tools?: WireBlock[];
}

/** The last block of the latest message that can carry a mark, if any. */
function latestMarkableBlock(messages: CacheableBody["messages"]): WireBlock | undefined {
  const content = messages.at(-1)?.content;
  if (!Array.isArray(content)) return undefined;
  for (let i = content.length - 1; i >= 0; i -= 1) {
    const block = content[i] as WireBlock;
    if (!UNMARKABLE_BLOCKS.has(String(block.type))) return block;
  }
  return undefined;
}

/**
 * Mark the body for `request.promptCache`, in place. Render order is tools, system, messages, and
 * a later mark covers everything before it, so when the marks exceed the limit the earliest system
 * marks are the ones dropped.
 */
export function applyPromptCache(body: CacheableBody, request: LlmRequest): void {
  const options = request.promptCache;
  if (options === undefined) return;
  const control = options.ttl === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" };
  const tool = body.tools?.at(-1);
  const message = options.scope === "conversation" ? latestMarkableBlock(body.messages) : undefined;
  const systemMarks = Array.isArray(body.system)
    ? body.system.filter((block) => block.cache_control !== undefined)
    : [];
  const systemBudget =
    MAX_CACHE_MARKS - (tool === undefined ? 0 : 1) - (message === undefined ? 0 : 1);
  const dropped = Math.max(0, systemMarks.length - systemBudget);
  systemMarks.forEach((block, index) => {
    if (index < dropped) delete block.cache_control;
    else block.cache_control = control;
  });
  if (tool !== undefined) tool.cache_control = control;
  if (message !== undefined) message.cache_control = control;
}
