/**
 * SE7 — provider-agnostic helpers for structured tool-result content
 * ({@link ToolResultContentBlock}). Named by CAPABILITY, not by provider:
 *
 * - `toBlockToolResultContent` — for a wire that ACCEPTS content blocks.
 * - `toStringToolResultContent` — for a string-only wire (fail-fast on an image).
 * - `describeMcpResultImages` — for a string-only wire, before the above: an MCP image becomes text.
 * - `renderToolResultContentText` — map the text parts through a fn (for the guard).
 *
 * Internal module, not part of the public API.
 */

import { ConfigurationError } from "../../errors.js";
import type { ToolResultContentBlock } from "../../types/content-blocks.js";
import type { LlmContentPart, LlmMessage } from "./types.js";

/**
 * For a block-capable provider wire: pass a string through unchanged, or forward
 * the structured blocks as-is (text + image).
 *
 * This is an INTENTIONAL identity: `ToolResultContentBlock` is defined to be
 * exactly the on-wire content-block shape that block-capable providers accept
 * for a tool result — `{ type: "text", text }` and
 * `{ type: "image", source: { type: "base64", media_type, data } }`. Because the
 * SDK type already IS the wire shape, no transformation is needed; this function
 * names that contract at the call site (and is the single seam to add a mapping
 * later, if a block-capable wire ever diverges from this shape). Do NOT add
 * SDK-internal fields to `ToolResultContentBlock` without updating this seam —
 * they would otherwise be forwarded verbatim onto the wire.
 */
export function toBlockToolResultContent(
  content: string | ToolResultContentBlock[],
): string | ToolResultContentBlock[] {
  return content;
}

/**
 * For a string-only provider wire: pass a string through; flatten text-only
 * blocks to a newline-joined string; **fail fast** with a typed
 * {@link ConfigurationError} when an image block is present — that provider
 * cannot carry an image in a tool result, and silently dropping it would hand
 * the model a lie (per error-handling policy).
 */
export function toStringToolResultContent(
  content: string | ToolResultContentBlock[],
  providerName: string,
  toolUseId?: string,
): string {
  if (typeof content === "string") return content;
  if (content.some((block) => block.type === "image")) {
    // #629 — the message was accurate and unhelpful. It named the surface ("in tool results") and
    // left the reader to work out that a tool had run at all: the person who hit it had attached an
    // image and asked about it, never asked for a tool, and had no way to connect the two.
    //
    // `toolUseId` and not the tool's NAME, deliberately. `LlmToolResultPart` carries the id only —
    // the name lives on the matching `LlmToolCallPart` in an earlier message, and the four sites
    // that construct a tool result do not have it either. The id is the correlation key that IS
    // here, it is what a reader can find in a transcript, and it does not pretend to be a name.
    throw new ConfigurationError(
      `provider "${providerName}" does not support image content in tool results` +
        (toolUseId === undefined
          ? ""
          : ` — the result of tool call ${toolUseId} carried an image`) +
        `, and this wire carries tool results as text only`,
    );
  }
  return content
    .filter(
      (block): block is Extract<ToolResultContentBlock, { type: "text" }> => block.type === "text",
    )
    .map((block) => block.text)
    .join("\n");
}

/**
 * For a string-only provider wire: the messages with every image in the result of an MCP tool
 * replaced by a line of text naming it. The refusal in {@link toStringToolResultContent} tells the
 * author of a custom tool about a result they can change; an MCP server picks its own content, so
 * refusing there ends the run and loses the text that came with the image (#38).
 *
 * The call is recognised by its `mcp_` name in the history (`mcpModelToolName`), which a replayed
 * session keeps too.
 */
export function describeMcpResultImages(messages: readonly LlmMessage[]): readonly LlmMessage[] {
  const mcpCalls = new Set<string>();
  for (const part of messages.flatMap((message) => message.content)) {
    if (part.type === "tool_use" && part.name.startsWith("mcp_")) mcpCalls.add(part.id);
  }
  if (mcpCalls.size === 0) return messages;
  const describe = (part: LlmContentPart): LlmContentPart =>
    part.type === "tool_result" && typeof part.content !== "string" && mcpCalls.has(part.toolUseId)
      ? { ...part, content: part.content.map(describeImage) }
      : part;
  return messages.map((message) => ({ ...message, content: message.content.map(describe) }));
}

function describeImage(block: ToolResultContentBlock): ToolResultContentBlock {
  if (block.type !== "image") return block;
  return {
    type: "text",
    text: `[image result (${block.source.media_type}) not forwarded to the model]`,
  };
}

/**
 * Apply `fn` to the text of a tool-result content (both the string form and the
 * text blocks of the structured form); image blocks pass through untouched.
 * Used by the tool-result guard so redaction/delimiting still covers text.
 */
export function renderToolResultContentText(
  content: string | ToolResultContentBlock[],
  fn: (text: string) => string,
): string | ToolResultContentBlock[] {
  if (typeof content === "string") return fn(content);
  return content.map((block) =>
    block.type === "text" ? { type: "text" as const, text: fn(block.text) } : block,
  );
}
