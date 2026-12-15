import { computeAggregate } from "../../../src/internal/eval/aggregate.js";
import type { EvalRowResult, EvalRun } from "../../../src/types/eval.js";

/** A finished run of one row, with the given score for each scorer. */
export function runOf(name: string, byScorer: Record<string, number>): EvalRun {
  const scores = Object.entries(byScorer).map(([scorer, score]) => ({ name: scorer, score }));
  const row: EvalRowResult = {
    index: 0,
    input: "q",
    output: "a",
    scores,
    meanScore: scores.reduce((sum, s) => sum + s.score, 0) / scores.length,
    durationMs: 1,
  };
  return {
    id: name,
    name,
    startedAt: 0,
    endedAt: 1,
    durationMs: 1,
    aggregate: computeAggregate([row]),
    rows: [row],
  };
}
