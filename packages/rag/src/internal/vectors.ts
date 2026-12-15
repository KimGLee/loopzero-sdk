/** Checks and arithmetic every vector store shares. */

import type { VectorFilter, VectorMetadataValue } from "loopzero-sdk";
import { ConfigurationError } from "loopzero-sdk/errors";

export const DEFAULT_LIMIT = 10;

export function checkDimension(index: string, expected: number, vector: readonly number[]): void {
  if (vector.length === expected && expected > 0 && vector.every(Number.isFinite)) return;
  throw new ConfigurationError(
    `vector index ${index} takes ${expected} finite numbers, got ${vector.length}`,
    { code: "vector_dimension_mismatch" },
  );
}

function dot(a: readonly number[], b: readonly number[]): number {
  return a.reduce((sum, value, position) => sum + value * (b[position] as number), 0);
}

/** 0 when either vector is all zeros, which has no direction. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const length = Math.sqrt(dot(a, a) * dot(b, b));
  return length === 0 ? 0 : dot(a, b) / length;
}

export function matchesFilter(
  metadata: Readonly<Record<string, VectorMetadataValue>>,
  filter: VectorFilter = {},
): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    const value = metadata[key];
    return value !== undefined && [wanted].flat().includes(value);
  });
}
