import type { VectorMatch, VectorQuery, VectorRecord, VectorStore } from "loopzero-sdk";
import {
  checkDimension,
  cosineSimilarity,
  DEFAULT_LIMIT,
  matchesFilter,
} from "./internal/vectors.js";

interface Index {
  readonly dimension: number;
  readonly records: Map<string, VectorRecord>;
}

/** Keeps the vectors in this process and compares every one. For tests and small collections. */
export function createInMemoryVectorStore(): VectorStore {
  const indexes = new Map<string, Index>();
  return {
    async upsert(name: string, records: readonly VectorRecord[]): Promise<void> {
      const [first] = records;
      if (first === undefined) return;
      const index = indexes.get(name) ?? { dimension: first.vector.length, records: new Map() };
      for (const { vector } of records) checkDimension(name, index.dimension, vector);
      for (const record of records) index.records.set(record.id, structuredClone(record));
      indexes.set(name, index);
    },
    async query(name: string, { vector, limit = DEFAULT_LIMIT, filter }: VectorQuery) {
      const index = indexes.get(name);
      if (index === undefined) return [];
      checkDimension(name, index.dimension, vector);
      return [...index.records.values()]
        .filter(({ metadata }) => matchesFilter(metadata ?? {}, filter))
        .map(
          (record): VectorMatch => ({
            id: record.id,
            score: cosineSimilarity(record.vector, vector),
            text: record.text,
            metadata: { ...record.metadata },
          }),
        )
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    },
    async delete(name: string, ids: readonly string[]): Promise<void> {
      for (const id of ids) indexes.get(name)?.records.delete(id);
    },
    async deleteIndex(name: string): Promise<void> {
      indexes.delete(name);
    },
  };
}
