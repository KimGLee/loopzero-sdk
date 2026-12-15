/**
 * Owner: none inside this package. `loopzero-rag` and `loopzero-storage-postgres` implement it.
 *
 * Where retrieval keeps its passages: named indexes of vectors, each with the text it stands for.
 * Whoever calls it makes the vectors, with one embedding model per index.
 *
 * @public
 */

/** What a passage can be filtered by. @public */
export type VectorMetadataValue = string | number | boolean;

/** @public */
export interface VectorRecord {
  /** Unique in its index. A record with the same id replaces the one before. */
  readonly id: string;
  readonly vector: readonly number[];
  readonly text: string;
  readonly metadata?: Readonly<Record<string, VectorMetadataValue>>;
}

/**
 * Every key has to match. A list matches any of its values, and an empty one matches nothing.
 *
 * @public
 */
export type VectorFilter = Readonly<
  Record<string, VectorMetadataValue | readonly VectorMetadataValue[]>
>;

/** @public */
export interface VectorQuery {
  readonly vector: readonly number[];
  /** Default 10. */
  readonly limit?: number;
  readonly filter?: VectorFilter;
}

/** @public */
export interface VectorMatch {
  readonly id: string;
  /** Cosine similarity, from -1 to 1. Higher is closer. */
  readonly score: number;
  readonly text: string;
  readonly metadata: Readonly<Record<string, VectorMetadataValue>>;
}

/** @public */
export interface VectorStore {
  /**
   * Writes the records, creating the index on first use. The first vector sets the index's
   * dimension; one of another length rejects and nothing is written.
   */
  upsert(index: string, records: readonly VectorRecord[]): Promise<void>;
  /** The closest records first. An index that does not exist has none. */
  query(index: string, query: VectorQuery): Promise<VectorMatch[]>;
  /** Removes records. Ids that are not there are ignored. */
  delete(index: string, ids: readonly string[]): Promise<void>;
  /** Removes the index and its records. One that does not exist is ignored. */
  deleteIndex(index: string): Promise<void>;
}
