/**
 * Retrieval over a graph of passages: each is tied to the ones most like it, so a question reaches a
 * passage that shares nothing with it through one that does.
 */
import type { VectorFilter, VectorMatch, VectorQuery, VectorRecord } from "loopzero-sdk";
import { ConfigurationError } from "loopzero-sdk/errors";
import {
  checkDimension,
  cosineSimilarity,
  DEFAULT_LIMIT,
  matchesFilter,
} from "./internal/vectors.js";

export interface PassageGraphOptions {
  /** How alike two passages have to be for an edge, as cosine similarity above 0. Default 0.7. */
  minSimilarity?: number;
  /** The most edges a passage starts with, its strongest. Default 10. */
  maxNeighbors?: number;
}

export interface PassageGraphQuery extends VectorQuery {
  /**
   * How much of the score stays with the passages closest to the question, above 0 and up to 1. At 1
   * the graph is not used. Lower reaches further. Default 0.3.
   */
  readonly focus?: number;
  /** How many of the closest passages the walk starts from. Default: `limit`. */
  readonly seeds?: number;
}

/** A match whose `score` is its share of the walk. All the shares add up to 1. */
export interface PassageGraphMatch extends VectorMatch {
  /** Cosine similarity to the question by itself. */
  readonly similarity: number;
}

/** From one passage to another, by position, and how alike they are. */
type Edge = readonly [from: number, to: number, weight: number];

interface Snapshot {
  readonly version: 1;
  readonly records: readonly VectorRecord[];
  readonly edges: readonly Edge[];
}

const DEFAULT_FOCUS = 0.3;
const MAX_STEPS = 100;
/** The walk stops when a step moves less than this. */
const SETTLED = 1e-9;

function invalid(message: string): ConfigurationError {
  return new ConfigurationError(`passage graph: ${message}`, { code: "invalid_passage_graph" });
}

function edgesOf(records: readonly VectorRecord[], options: PassageGraphOptions): Edge[] {
  const { minSimilarity = 0.7, maxNeighbors = 10 } = options;
  if (!(minSimilarity > 0 && minSimilarity <= 1) || !(maxNeighbors >= 1)) {
    throw invalid("minSimilarity goes from above 0 to 1, and maxNeighbors from 1");
  }
  const edges = new Map<string, Edge>();
  records.forEach(({ vector }, from) => {
    const nearest = records
      .map((other, to): Edge => [from, to, cosineSimilarity(vector, other.vector)])
      .filter(([, to, weight]) => to !== from && weight >= minSimilarity)
      .sort((a, b) => b[2] - a[2])
      .slice(0, maxNeighbors);
    // An edge goes both ways, so the pair is kept once, whoever picked it.
    for (const [, to, weight] of nearest) {
      const [low, high] = from < to ? [from, to] : [to, from];
      edges.set(`${low} ${high}`, [low, high, weight]);
    }
  });
  return [...edges.values()];
}

/** Each weight as its part of the total. */
function shares(weights: ReadonlyMap<number, number>): Map<number, number> {
  const total = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
  return new Map([...weights].map(([at, weight]) => [at, weight / total]));
}

/** Where a walker that keeps going back to `start` spends its time (personalized PageRank). */
function walk(
  neighbors: readonly ReadonlyMap<number, number>[],
  start: ReadonlyMap<number, number>,
  focus: number,
): number[] {
  const initial = neighbors.map((_, at) => start.get(at) ?? 0);
  let current = initial;
  for (let step = 0; step < MAX_STEPS; step++) {
    const next = initial.map((share) => share * focus);
    current.forEach((mass, at) => {
      const ways = neighbors[at] as ReadonlyMap<number, number>;
      // With nowhere to go, the walker goes back to the start.
      const targets = ways.size === 0 ? start : ways;
      for (const [to, share] of targets) {
        next[to] = (next[to] as number) + mass * (1 - focus) * share;
      }
    });
    const moved = next.reduce((sum, mass, at) => sum + Math.abs(mass - (current[at] as number)), 0);
    current = next;
    if (moved < SETTLED) break;
  }
  return current;
}

export class PassageGraph {
  private readonly neighbors: readonly ReadonlyMap<number, number>[];

  private constructor(
    private readonly records: readonly VectorRecord[],
    private readonly edges: readonly Edge[],
  ) {
    const weights = records.map(() => new Map<number, number>());
    for (const [from, to, weight] of edges) {
      const [near, far] = [weights[from], weights[to]];
      if (near === undefined || far === undefined) throw invalid(`no passage ${from} or ${to}`);
      near.set(to, weight);
      far.set(from, weight);
    }
    this.neighbors = weights.map(shares);
  }

  /** Compares every pair of passages, so the time grows with the square of how many there are. */
  static from(records: readonly VectorRecord[], options: PassageGraphOptions = {}): PassageGraph {
    const unique = [...new Map(records.map((record) => [record.id, record])).values()];
    const dimension = unique[0]?.vector.length ?? 0;
    for (const { vector } of unique) checkDimension("passage graph", dimension, vector);
    return new PassageGraph(structuredClone(unique), edgesOf(unique, options));
  }

  /** The graph `serialize` wrote, with its edges as they were. */
  static deserialize(text: string): PassageGraph {
    const { version, records, edges } = JSON.parse(text) as Snapshot;
    if (version !== 1) throw invalid(`cannot read version ${String(version)}`);
    return new PassageGraph(records, edges);
  }

  /** JSON with the passages, their vectors and the edges. */
  serialize(): string {
    const snapshot: Snapshot = { version: 1, records: this.records, edges: this.edges };
    return JSON.stringify(snapshot);
  }

  /** How many passages and edges it has. */
  get size(): { passages: number; edges: number } {
    return { passages: this.records.length, edges: this.edges.length };
  }

  /**
   * Starts at the passages closest to the question and walks the graph from them. `filter` chooses
   * what comes back, and not what the walk may cross.
   */
  query({
    vector,
    limit = DEFAULT_LIMIT,
    filter,
    focus = DEFAULT_FOCUS,
    seeds = limit,
  }: PassageGraphQuery): PassageGraphMatch[] {
    const [first] = this.records;
    if (first === undefined) return [];
    checkDimension("passage graph", first.vector.length, vector);
    if (!(focus > 0 && focus <= 1)) throw invalid(`focus goes from above 0 to 1, got ${focus}`);
    const similarity = this.records.map((record) => cosineSimilarity(record.vector, vector));
    const start = similarity
      .map((score, at) => [at, score] as const)
      .filter(([, score]) => score > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, seeds);
    const scores = walk(this.neighbors, shares(new Map(start)), focus);
    return this.matches(scores, similarity, filter).slice(0, limit);
  }

  private matches(
    scores: readonly number[],
    similarity: readonly number[],
    filter: VectorFilter | undefined,
  ): PassageGraphMatch[] {
    return this.records
      .map(({ id, text, metadata = {} }, at) => ({
        id,
        text,
        metadata,
        score: scores[at] as number,
        similarity: similarity[at] as number,
      }))
      .filter(({ score, metadata }) => score > 0 && matchesFilter(metadata, filter))
      .sort((a, b) => b.score - a.score || b.similarity - a.similarity);
  }
}
