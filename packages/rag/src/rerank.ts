/** Puts the matches of a search in the order a second, more careful reader gives them. */
import { LoopZeroAgentError } from "loopzero-sdk/errors";

/**
 * Says how well each text answers the query, in the order given. Higher is better. A reranking
 * endpoint and a prompt to a model both fit.
 */
export type RelevanceScorer = (
  query: string,
  texts: readonly string[],
) => Promise<readonly number[]>;

export interface RerankOptions {
  scorer: RelevanceScorer;
  /** How many to return. Default: all. */
  limit?: number;
}

/** A match with the scorer's `score`, and the one the search gave it. */
export type Reranked<Match> = Match & { readonly score: number; readonly searchScore: number };

/** Matches the scorer rates the same keep the order of the search. */
export async function rerank<Match extends { readonly text: string; readonly score: number }>(
  matches: readonly Match[],
  query: string,
  { scorer, limit = matches.length }: RerankOptions,
): Promise<Reranked<Match>[]> {
  if (matches.length === 0) return [];
  const scores = await scorer(
    query,
    matches.map(({ text }) => text),
  );
  if (scores.length !== matches.length || !scores.every(Number.isFinite)) {
    throw new LoopZeroAgentError(
      `rerank: the scorer must give one finite number for each of ${matches.length} texts, got ${JSON.stringify(scores)}`,
      { code: "invalid_rerank_scores" },
    );
  }
  return matches
    .map((match, index) => ({ ...match, searchScore: match.score, score: scores[index] as number }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
