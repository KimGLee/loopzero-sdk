import { CHARS_PER_TOKEN, estimateTokens } from "../../../../compaction.js";
import { truncateWithMarker } from "../../context/context-loaders.js";
import { escapeBlockBody } from "../escape.js";
import type {
  ContextSourceForAssembly,
  SystemPromptAssemblyContext,
  SystemPromptProvider,
} from "../types.js";

/**
 * Contributes the `<context>` block (ADR D3 / D9).
 *
 * - Drops `excluded` sources.
 * - Truncates per source proportionally when the total exceeds the budget.
 * - Enforces a per-source floor (`MIN_SOURCE_TOKENS`) so a tiny budget shared
 *   across many sources still yields meaningful slices.
 * - Escapes every source body through `escapeBlockBody` before embedding.
 *
 * @internal
 */
export class ContextPromptProvider implements SystemPromptProvider {
  readonly id = "context";
  readonly priority = 10;

  contribute(ctx: SystemPromptAssemblyContext): Promise<string | undefined> {
    if (ctx.contextSnapshot === undefined) return Promise.resolve(undefined);
    const included = ctx.contextSnapshot.sources.filter((src) => src.status !== "excluded");
    if (included.length === 0) return Promise.resolve(undefined);
    const fitted = fitToBudget(included, ctx.contextMaxTokens);
    const body = fitted.map((src) => formatSource(src.name, src.content)).join("\n");
    return Promise.resolve(`<context>\n${body}\n</context>`);
  }
}

const MIN_SOURCE_TOKENS = 50;

/** Shares `maxTokens` out by size, in estimated tokens. The shares never add up to more than it. */
function fitToBudget(
  sources: ReadonlyArray<ContextSourceForAssembly>,
  maxTokens: number | undefined,
): ReadonlyArray<ContextSourceForAssembly> {
  if (maxTokens === undefined || maxTokens <= 0) return sources;
  const sizes = sources.map((src) => estimateTokens(src.content));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (total <= maxTokens) return sources;
  const floor = Math.min(MIN_SOURCE_TOKENS, Math.floor(maxTokens / sources.length));
  const remaining = Math.max(0, maxTokens - floor * sources.length);
  return sources.map((src, i) => {
    const allotted = floor + Math.floor(((sizes[i] ?? 0) / total) * remaining);
    const { finalContent } = truncateWithMarker(src.content, allotted * CHARS_PER_TOKEN);
    return { ...src, content: finalContent };
  });
}

function formatSource(name: string, content: string): string {
  if (content.length === 0) {
    return `  <source name="${escapeAttribute(name)}" />`;
  }
  return `  <source name="${escapeAttribute(name)}">\n    ${escapeBlockBody(content)}\n  </source>`;
}

function escapeAttribute(name: string): string {
  return name.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
