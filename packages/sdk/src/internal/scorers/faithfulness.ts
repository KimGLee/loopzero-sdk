/**
 * Faithfulness judge scorer: extract the answer's claims (call 1), then judge each against the
 * context (call 2). Score = supported claims / claims. Context recall and summarization ask the
 * same two questions of other texts, through {@link extractClaims} and {@link judgeSupport}.
 */

import { z } from "zod";

import type { Score, ScoreContext } from "../../types/eval.js";
import { judgeJson, type LlmJudgeTransportOptions } from "./llm-judge.js";

export interface FaithfulnessOptions extends LlmJudgeTransportOptions {
  /** `ScoreContext.metadata` key holding the context (string or string[]). Default `"context"`. */
  readonly contextKey?: string;
}

const claimsSchema = z.object({ claims: z.array(z.string()) });
const verdictsSchema = z.object({
  verdicts: z.array(z.object({ index: z.number().int(), supported: z.boolean() })),
});

const MAX_LISTED = 5;
const MAX_CLAIM_CHARS = 120;

/** The passages under a metadata key, in the order given; `undefined` when there are none to read. */
export function readPassages(ctx: ScoreContext | undefined, key: string): string[] | undefined {
  const raw = ctx?.metadata?.[key];
  const parts = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : [];
  if (!parts.every((p) => typeof p === "string")) return undefined;
  const passages = (parts as string[]).filter((p) => p.trim() !== "");
  return passages.length === 0 ? undefined : passages;
}

function claimsPrompt(text: string): string {
  return [
    "Break the TEXT into a list of short, self-contained factual claims.",
    "",
    "TEXT:",
    '"""',
    text,
    '"""',
    "",
    'Reply with the JSON object ONLY: {"claims": ["<claim>", ...]}. Use an empty list if there are no factual claims.',
  ].join("\n");
}

function verdictsPrompt(claims: readonly string[], context: string): string {
  return [
    "For each numbered CLAIM, decide whether it is supported by the CONTEXT alone.",
    "",
    "CONTEXT:",
    '"""',
    context,
    '"""',
    "",
    "CLAIMS:",
    ...claims.map((c, i) => `${i}. ${c}`),
    "",
    'Reply with the JSON object ONLY: {"verdicts": [{"index": <claim number>, "supported": <true|false>}, ...]} with exactly one verdict per claim.',
  ].join("\n");
}

/**
 * The numbers a judge said yes to. Its verdicts must cover `count` items exactly once each;
 * otherwise the reply is unusable.
 */
export function acceptedIndexes(
  verdicts: ReadonlyArray<{ index: number; accepted: boolean }>,
  count: number,
): Set<number> | undefined {
  const seen = new Set<number>();
  const accepted = new Set<number>();
  for (const v of verdicts) {
    if (v.index < 0 || v.index >= count || seen.has(v.index)) return undefined;
    seen.add(v.index);
    if (v.accepted) accepted.add(v.index);
  }
  return seen.size === count ? accepted : undefined;
}

function listed(claims: readonly string[]): string {
  const shown = claims
    .slice(0, MAX_LISTED)
    .map((c) => (c.length > MAX_CLAIM_CHARS ? `${c.slice(0, MAX_CLAIM_CHARS)}…` : c));
  const more = claims.length > MAX_LISTED ? ` (+${claims.length - MAX_LISTED} more)` : "";
  return `${shown.join(" | ")}${more}`;
}

type Judged<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; score: Score };

/** The factual claims `text` makes. `prompt` replaces the default question. 1 judge call. */
export async function extractClaims(
  options: LlmJudgeTransportOptions,
  text: string,
  prompt: (text: string) => string = claimsPrompt,
): Promise<Judged<string[]>> {
  const reply = await judgeJson(prompt(text), options, claimsSchema);
  return reply.ok ? { ok: true, value: reply.value.claims } : reply;
}

/** The share of `claims` that `text` supports, with the others named. 1 judge call. */
export async function judgeSupport(
  options: LlmJudgeTransportOptions,
  claims: readonly string[],
  text: string,
): Promise<Judged<{ ratio: number; unsupported?: string }>> {
  const reply = await judgeJson(verdictsPrompt(claims, text), options, verdictsSchema);
  if (!reply.ok) return reply;
  const supported = acceptedIndexes(
    reply.value.verdicts.map((v) => ({ index: v.index, accepted: v.supported })),
    claims.length,
  );
  if (supported === undefined) {
    return { ok: false, score: { score: 0, reason: "judge_unparseable" } };
  }
  const bad = claims.filter((_, i) => !supported.has(i));
  const ratio = supported.size / claims.length;
  return { ok: true, value: bad.length === 0 ? { ratio } : { ratio, unsupported: listed(bad) } };
}

export async function scoreFaithfulness(
  options: FaithfulnessOptions,
  output: string,
  context: ScoreContext | undefined,
): Promise<Score> {
  const passages = readPassages(context, options.contextKey ?? "context");
  if (passages === undefined) return { score: 0, reason: "context_missing" };
  const claims = await extractClaims(options, output);
  if (!claims.ok) return claims.score;
  if (claims.value.length === 0) return { score: 1, reason: "no_claims" };
  const support = await judgeSupport(options, claims.value, passages.join("\n\n"));
  if (!support.ok) return support.score;
  const { ratio, unsupported } = support.value;
  return unsupported === undefined
    ? { score: ratio }
    : { score: ratio, reason: `unsupported: ${unsupported}` };
}
