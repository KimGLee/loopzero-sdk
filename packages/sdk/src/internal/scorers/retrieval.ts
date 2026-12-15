/**
 * The two judge scorers for a retrieval step: recall asks whether the passages hold what the
 * reference answer says, precision asks whether the useful passages come first.
 */

import { z } from "zod";

import type { Score, ScoreContext } from "../../types/eval.js";
import { acceptedIndexes, extractClaims, judgeSupport, readPassages } from "./faithfulness.js";
import { judgeJson, type LlmJudgeTransportOptions } from "./llm-judge.js";

export interface RetrievalScorerOptions extends LlmJudgeTransportOptions {
  /** `ScoreContext.metadata` key holding the passages (string or string[]). Default `"context"`. */
  readonly contextKey?: string;
}

const relevanceSchema = z.object({
  verdicts: z.array(z.object({ index: z.number().int(), relevant: z.boolean() })),
});

/** The passages and the reference answer, or the score for a row that lacks one of them. */
function readRow(
  options: RetrievalScorerOptions,
  expected: unknown,
  context: ScoreContext | undefined,
): { passages: string[]; reference: string } | Score {
  if (typeof expected !== "string") return { score: 0, reason: "expected_not_string" };
  if (expected.trim() === "") return { score: 0, reason: "expected_empty" };
  const passages = readPassages(context, options.contextKey ?? "context");
  if (passages === undefined) return { score: 0, reason: "context_missing" };
  return { passages, reference: expected };
}

export async function scoreContextRecall(
  options: RetrievalScorerOptions,
  expected: unknown,
  context: ScoreContext | undefined,
): Promise<Score> {
  const row = readRow(options, expected, context);
  if ("score" in row) return row;
  const claims = await extractClaims(options, row.reference);
  if (!claims.ok) return claims.score;
  if (claims.value.length === 0) return { score: 0, reason: "expected_has_no_claims" };
  const support = await judgeSupport(options, claims.value, row.passages.join("\n\n"));
  if (!support.ok) return support.score;
  const { ratio, unsupported } = support.value;
  return unsupported === undefined
    ? { score: ratio }
    : { score: ratio, reason: `not_retrieved: ${unsupported}` };
}

function relevancePrompt(question: string, reference: string, passages: readonly string[]): string {
  return [
    "For each numbered PASSAGE, decide whether it helps to reach the REFERENCE ANSWER to the QUESTION.",
    "",
    "QUESTION:",
    '"""',
    question,
    '"""',
    "",
    "REFERENCE ANSWER:",
    '"""',
    reference,
    '"""',
    "",
    "PASSAGES:",
    ...passages.map((p, i) => `${i}. ${p}`),
    "",
    'Reply with the JSON object ONLY: {"verdicts": [{"index": <passage number>, "relevant": <true|false>}, ...]} with exactly one verdict per passage.',
  ].join("\n");
}

/** Average precision: the mean, over the useful passages, of the precision at each one's rank. */
function averagePrecision(relevant: ReadonlySet<number>, count: number): number {
  let found = 0;
  let sum = 0;
  for (let i = 0; i < count; i += 1) {
    if (!relevant.has(i)) continue;
    found += 1;
    sum += found / (i + 1);
  }
  return sum / found;
}

export async function scoreContextPrecision(
  options: RetrievalScorerOptions,
  expected: unknown,
  context: ScoreContext | undefined,
): Promise<Score> {
  const row = readRow(options, expected, context);
  if ("score" in row) return row;
  const { passages, reference } = row;
  const reply = await judgeJson(
    relevancePrompt(context?.input ?? "", reference, passages),
    options,
    relevanceSchema,
  );
  if (!reply.ok) return reply.score;
  const relevant = acceptedIndexes(
    reply.value.verdicts.map((v) => ({ index: v.index, accepted: v.relevant })),
    passages.length,
  );
  if (relevant === undefined) return { score: 0, reason: "judge_unparseable" };
  if (relevant.size === 0) return { score: 0, reason: "no_relevant_passage" };
  const score = averagePrecision(relevant, passages.length);
  if (relevant.size === passages.length) return { score };
  const others = passages.map((_, i) => i).filter((i) => !relevant.has(i));
  return { score, reason: `not_relevant: passages ${others.join(", ")}` };
}
