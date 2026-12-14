import type { ToolResultContentBlock } from "../../types/content-blocks.js";
import type { McpToolCallContent } from "./rpc-helpers.js";

/**
 * Turns the parts of an MCP `tools/call` result into what the model receives.
 *
 * A result made only of text stays a plain string, the shape every provider wire takes. Any other
 * part makes the result a block list: images pass as image blocks, an embedded text resource passes
 * its text, and the parts no model wire carries (audio, a binary resource, a link to a resource)
 * become a line of text naming what came back, so the model never sees an empty result where the
 * server answered.
 *
 * @internal
 */
export function toolCallContentForModel(
  parts: readonly McpToolCallContent[],
): string | ToolResultContentBlock[] {
  if (parts.every((part) => part.type === "text")) {
    return parts.map((part) => part.text).join("\n");
  }
  return parts.map(blockFor);
}

function blockFor(part: McpToolCallContent): ToolResultContentBlock {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "image":
      return {
        type: "image",
        source: { type: "base64", media_type: part.mimeType, data: part.data },
      };
    case "audio":
      return { type: "text", text: `[audio result (${part.mimeType}) not forwarded to the model]` };
    case "resource_link":
      return { type: "text", text: describeResourceLink(part.uri, part.name, part.mimeType) };
    case "resource": {
      const { uri, mimeType, text } = part.resource;
      if (text !== undefined) return { type: "text", text };
      return {
        type: "text",
        text: `[binary resource ${uri}${mimeType === undefined ? "" : ` (${mimeType})`} not forwarded to the model]`,
      };
    }
    default:
      return unknownPart(part);
  }
}

function describeResourceLink(
  uri: string,
  name: string | undefined,
  mimeType: string | undefined,
): string {
  const label = name === undefined ? "" : ` ${name}`;
  const type = mimeType === undefined ? "" : ` (${mimeType})`;
  return `[resource link${label}${type}: ${uri}]`;
}

/** A part type this client does not know: name it rather than drop it. */
function unknownPart(part: never): ToolResultContentBlock {
  const type = (part as { type?: unknown }).type;
  return {
    type: "text",
    text: `[unsupported MCP content part of type ${String(type)} not forwarded to the model]`,
  };
}
