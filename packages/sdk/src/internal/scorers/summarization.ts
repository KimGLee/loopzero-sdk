/**
 * Summarization judge scorer. A summary can fail two ways, by saying what the source does not and by
 * leaving out what matters, so the score is the lower of the two ratios.
 */

import type { Score, ScoreContext } from "../../types/eval.js";
import { extractClaims, judgeSupport, readPassages } from "./faithfulness.js";
import type { LlmJudgeTransportOptions } from "./llm-judge.js";

export interface SummarizationOptions extends LlmJudgeTransportOptions {
  /**
   * `ScoreContext.metadata` key holding the text that was summarized (string or string[]). Default
   * `"source"`. A row without it is scored against its `input`.
   */
  readonly sourceKey?: string;
}

const MAX_KEY_POINTS = 10;

function keyPointsPrompt(source: string): string {
  return [
    `List the key points of the SOURCE, at most ${MAX_KEY_POINTS}: the facts a reader would miss if a summary left them out. Write each as a short, self-contained claim.`,
    "",
    "SOURCE:",
    '"""',
    source,
    '"""',
    "",
    'Reply with the JSON object ONLY: {"claims": ["<key point>", ...]}.',
  ].join("\n");
}

type Support = Awaited<ReturnType<typeof judgeSupport>>;

/** The share of the claims `from` makes that `against` supports, or `whenNone` if it makes none. */
async function sharedClaims(
  options: LlmJudgeTransportOptions,
  texts: { readonly from: string; readonly against: string },
  whenNone: string,
  prompt?: (text: string) => string,
): Promise<Support> {
  const claims = await extractClaims(options, texts.from, prompt);
  if (!claims.ok) return claims;
  if (claims.value.length === 0) return { ok: false, score: { score: 0, reason: whenNone } };
  return judgeSupport(options, claims.value, texts.against);
}

function sourceOf(options: SummarizationOptions, context: ScoreContext | undefined): string {
  const passages = readPassages(context, options.sourceKey ?? "source");
  return passages?.join("\n\n") ?? context?.input ?? "";
}

export async function scoreSummarization(
  options: SummarizationOptions,
  output: string,
  context: ScoreContext | undefined,
): Promise<Score> {
  if (output.trim() === "") return { score: 0, reason: "summary_empty" };
  const source = sourceOf(options, context);
  if (source.trim() === "") return { score: 0, reason: "source_missing" };

  const faithful = await sharedClaims(options, { from: output, against: source }, "no_claims");
  if (!faithful.ok) return faithful.score;
  const covered = await sharedClaims(
    options,
    { from: source, against: output },
    "source_has_no_key_points",
    keyPointsPrompt,
  );
  if (!covered.ok) return covered.score;

  const invented = faithful.value.unsupported;
  const missing = covered.value.unsupported;
  const reason = [
    `faithfulness=${faithful.value.ratio.toFixed(2)}`,
    `coverage=${covered.value.ratio.toFixed(2)}`,
    invented && `unsupported: ${invented}`,
    missing && `left out: ${missing}`,
  ];
  return {
    score: Math.min(faithful.value.ratio, covered.value.ratio),
    reason: reason.filter(Boolean).join("; "),
  };
}
