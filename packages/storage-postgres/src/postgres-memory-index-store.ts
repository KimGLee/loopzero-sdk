import type {
  MemoryIndexChunk,
  MemoryIndexChunkRow,
  MemoryIndexEmbeddingIdentity,
  MemoryIndexFile,
  MemoryIndexOpenRequest,
  MemoryIndexSession,
  MemoryIndexStore,
  MemoryIndexTextMatch,
  MemoryIndexVectorMatch,
} from "loopzero-sdk";
import { ConfigurationError } from "loopzero-sdk/errors";

import type { PostgresStorageOperation } from "./errors.js";
import { MEMORY_INDEX_TRACK, MEMORY_INDEX_VECTOR_TRACK } from "./internal/family-tracks.js";
import { chunkSearchText, keywordQuery } from "./internal/index-text.js";
import {
  type ChunkRow,
  chunksByIdSql,
  insertChunksSql,
  nearestChunksSql,
  substringSearchSql,
  type TextMatchRow,
  textSearchSql,
  upsertEmbeddingsSql,
  upsertFileSql,
} from "./internal/memory-index-queries.js";
import { vectorLiteral } from "./internal/memory-queries.js";
import { applyMigrations } from "./internal/migrations.js";
import type { PostgresPoolClient } from "./internal/pool.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";
import { ensureVectorExtension } from "./internal/vector-extension.js";
import {
  type AnnIndexPlan,
  buildHnswIndex,
  hasIterativeScan,
  hnswPlan,
} from "./internal/vector-index.js";

/**
 * Options for {@link PostgresMemoryIndexStore}: where to connect, plus how vectors are searched.
 *
 * @public
 */
export interface PostgresMemoryIndexStoreOptions extends PostgresConnectionOptions {
  /**
   * How vectors are searched. `"hnsw"` (the default) builds a pgvector HNSW index (L2 distance) for
   * each embedding dimension an index opens with, over `vector` up to 2,000 dimensions and over
   * `halfvec` up to 4,000; above that the search stays exact. `"exact"` scans every vector of the
   * memory root, which returns the true nearest chunks, as the SQLite index does, at a cost that
   * grows with the corpus.
   */
  readonly vectorIndex?: "hnsw" | "exact";
  /**
   * The HNSW candidate list per search (`hnsw.ef_search`), 1..1000. Default 100. Ignored with
   * `vectorIndex: "exact"`.
   */
  readonly efSearch?: number;
}

const DEFAULT_EF_SEARCH = 100;

/** The store methods a session runs its statements through. */
interface SessionBackend {
  readonly quotedSchema: string;
  run<Row>(operation: PostgresStorageOperation, text: string, values: unknown[]): Promise<Row[]>;
  inTransaction<T>(
    operation: PostgresStorageOperation,
    body: (client: PostgresPoolClient) => Promise<T>,
  ): Promise<T>;
  nearest(
    rootId: string,
    dimension: number,
    vector: ReadonlyArray<number>,
    limit: number,
  ): Promise<MemoryIndexVectorMatch[]>;
  invalidVector(operation: PostgresStorageOperation, message: string): never;
}

function chunkRow(row: ChunkRow): MemoryIndexChunkRow {
  return {
    chunkId: Number(row.chunk_id),
    relPath: row.rel_path,
    source: row.source as MemoryIndexChunkRow["source"],
    startLine: row.start_line,
    endLine: row.end_line,
    text: row.text,
  };
}

/** The rows of one memory root. Holds no connection: every call borrows one from the store's pool. */
class PostgresMemoryIndexSession implements MemoryIndexSession {
  constructor(
    private readonly db: SessionBackend,
    private readonly rootId: string,
    private readonly dimension: number | undefined,
  ) {}

  private get s(): string {
    return this.db.quotedSchema;
  }

  async counts(): Promise<{ files: number; chunks: number }> {
    const [row] = await this.db.run<{ files: string; chunks: string }>(
      "readIndex",
      `SELECT (SELECT count(*) FROM ${this.s}.memory_index_files WHERE root_id = $1) AS files, ` +
        `(SELECT count(*) FROM ${this.s}.memory_index_chunks WHERE root_id = $1) AS chunks`,
      [this.rootId],
    );
    return { files: Number(row?.files ?? 0), chunks: Number(row?.chunks ?? 0) };
  }

  async indexedFiles(): Promise<ReadonlyMap<string, string>> {
    const rows = await this.db.run<{ path: string; hash: string }>(
      "readIndex",
      `SELECT path, hash FROM ${this.s}.memory_index_files WHERE root_id = $1`,
      [this.rootId],
    );
    return new Map(rows.map((row) => [row.path, row.hash]));
  }

  async replaceFile(file: MemoryIndexFile, chunks: ReadonlyArray<MemoryIndexChunk>): Promise<void> {
    const search = chunks.map((chunk) => chunkSearchText(chunk.text));
    await this.db.inTransaction("writeIndex", async (client) => {
      const { rows } = await client.query(upsertFileSql(this.s), [
        this.rootId,
        file.absPath,
        file.relPath,
        Math.floor(file.mtimeMs),
        file.hash,
        file.source,
      ]);
      const fileId = (rows[0] as { file_id: string }).file_id;
      await client.query(`DELETE FROM ${this.s}.memory_index_chunks WHERE file_id = $1`, [fileId]);
      if (chunks.length === 0) return;
      await client.query(insertChunksSql(this.s), [
        fileId,
        this.rootId,
        chunks.map((c) => c.startLine),
        chunks.map((c) => c.endLine),
        chunks.map((c) => c.text),
        chunks.map((c) => c.hash),
        search.map((t) => t.tokenCount),
        search.map((t) => t.vector),
      ]);
    });
  }

  async removeFile(absPath: string): Promise<void> {
    await this.db.run(
      "writeIndex",
      `DELETE FROM ${this.s}.memory_index_files WHERE root_id = $1 AND path = $2`,
      [this.rootId, absPath],
    );
  }

  async textSearch(query: string, limit: number): Promise<MemoryIndexTextMatch[]> {
    const parsed = keywordQuery(query);
    if (parsed === undefined) return [];
    const rows = await this.db.run<TextMatchRow>("searchIndex", textSearchSql(this.s), [
      this.rootId,
      parsed.match,
      parsed.terms.map((t) => t.words.join(" ")),
      parsed.terms.map((t) => t.prefix),
      parsed.terms.map((t) => t.query),
      limit,
    ]);
    return rows.map((row) => ({ ...chunkRow(row), relevance: Number(row.relevance) }));
  }

  async substringSearch(query: string, limit: number): Promise<MemoryIndexChunkRow[]> {
    const rows = await this.db.run<ChunkRow>("searchIndex", substringSearchSql(this.s), [
      this.rootId,
      query,
      limit,
    ]);
    return rows.map(chunkRow);
  }

  async chunksById(ids: ReadonlyArray<number>): Promise<MemoryIndexChunkRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.run<ChunkRow>("readIndex", chunksByIdSql(this.s), [
      this.rootId,
      ids.map(String),
    ]);
    return rows.map(chunkRow);
  }

  async chunksWithoutEmbedding(): Promise<Array<{ chunkId: number; text: string }>> {
    const rows = await this.db.run<{ chunk_id: string; text: string }>(
      "readIndex",
      `SELECT c.chunk_id, c.text FROM ${this.s}.memory_index_chunks c ` +
        `LEFT JOIN ${this.s}.memory_index_embeddings e USING (chunk_id) ` +
        "WHERE c.root_id = $1 AND e.chunk_id IS NULL ORDER BY c.chunk_id",
      [this.rootId],
    );
    return rows.map((row) => ({ chunkId: Number(row.chunk_id), text: row.text }));
  }

  async writeEmbeddings(
    rows: ReadonlyArray<{ chunkId: number; vector: ReadonlyArray<number> }>,
  ): Promise<void> {
    const dimension = this.requireDimension("writeEmbeddings");
    if (rows.length === 0) return;
    const bad = rows.find(
      (row) => row.vector.length !== dimension || !row.vector.every((x) => Number.isFinite(x)),
    );
    if (bad !== undefined) {
      this.db.invalidVector(
        "writeIndex",
        `the vector for chunk ${String(bad.chunkId)} has ${String(bad.vector.length)} values, ` +
          `expected ${String(dimension)} finite numbers`,
      );
    }
    await this.db.run("writeIndex", upsertEmbeddingsSql(this.s), [
      this.rootId,
      dimension,
      rows.map((row) => String(row.chunkId)),
      rows.map((row) => vectorLiteral(row.vector)),
    ]);
  }

  async nearestChunks(
    vector: ReadonlyArray<number>,
    limit: number,
  ): Promise<MemoryIndexVectorMatch[]> {
    const dimension = this.requireDimension("nearestChunks");
    if (vector.length !== dimension) {
      this.db.invalidVector(
        "searchIndex",
        `the query vector has ${String(vector.length)} values, expected ${String(dimension)}`,
      );
    }
    return this.db.nearest(this.rootId, dimension, vector, limit);
  }

  private requireDimension(method: string): number {
    if (this.dimension === undefined) {
      throw new ConfigurationError(
        `PostgresMemoryIndexStore: ${method} needs an index opened with an embedding`,
        { code: "memory_index_not_hybrid" },
      );
    }
    return this.dimension;
  }
}

/**
 * The SDK's memory index (`memory_search`) in PostgreSQL. Pass it as `memory.index.store` (or as
 * `store` to `Memory.openIndex`) and the chunks, their keyword index and their vectors live here
 * instead of in `<memory root>/.index/memory.sqlite`, which is then never created.
 *
 * Search returns what the SQLite index returns: keyword relevance is BM25 with FTS5's constants over
 * the same tokens FTS5 makes, and vectors are compared by L2 distance, as sqlite-vec does. Each
 * memory root keeps its own rows, so roots of many agents and users can share one schema. The
 * markdown files stay on disk: this is the derived index, rebuilt by the next sync, and it is not
 * part of {@link backupPostgresStore}.
 *
 * Failures are {@link PostgresStorageError} naming the operation (`openIndex`, `readIndex`,
 * `writeIndex`, `searchIndex`), or {@link PostgresExtensionUnavailableError} when an index opens
 * with an embedding and pgvector cannot be created.
 *
 * @public
 */
export class PostgresMemoryIndexStore extends PostgresStoreBase implements MemoryIndexStore {
  private readonly wantsAnnIndex: boolean;
  private readonly efSearch: number;
  /** Per dimension: the HNSW plan (undefined means an exact scan), once its vectors are ready. */
  private readonly vectorReady = new Map<number, Promise<AnnIndexPlan | undefined>>();
  private iterativeScan = false;

  constructor(options: PostgresMemoryIndexStoreOptions) {
    super("PostgresMemoryIndexStore", options, [MEMORY_INDEX_TRACK]);
    const vectorIndex = options.vectorIndex ?? "hnsw";
    if (vectorIndex !== "hnsw" && vectorIndex !== "exact") {
      throw new ConfigurationError(
        `PostgresMemoryIndexStore vectorIndex must be "hnsw" or "exact", got ${String(vectorIndex)}`,
      );
    }
    this.wantsAnnIndex = vectorIndex === "hnsw";
    const efSearch = options.efSearch ?? DEFAULT_EF_SEARCH;
    if (!Number.isInteger(efSearch) || efSearch < 1 || efSearch > 1000) {
      throw new ConfigurationError(
        `PostgresMemoryIndexStore efSearch must be an integer from 1 to 1000, got ${String(efSearch)}`,
      );
    }
    this.efSearch = efSearch;
  }

  async openIndex(request: MemoryIndexOpenRequest): Promise<MemoryIndexSession> {
    const { embedding } = request;
    if (request.memoryRoot.trim() === "") {
      throw new ConfigurationError("PostgresMemoryIndexStore needs a non-empty memoryRoot");
    }
    if (
      embedding !== undefined &&
      !(Number.isInteger(embedding.dimension) && embedding.dimension > 0)
    ) {
      throw new ConfigurationError(
        `PostgresMemoryIndexStore needs a positive integer embedding dimension, got ${String(embedding.dimension)}`,
      );
    }
    const [root] = await this.query<{ root_id: string }>(
      "openIndex",
      `INSERT INTO ${this.quotedSchema}.memory_index_roots (memory_root) VALUES ($1) ` +
        "ON CONFLICT (memory_root) DO UPDATE SET memory_root = EXCLUDED.memory_root RETURNING root_id",
      [request.memoryRoot],
    );
    const rootId = root?.root_id ?? this.fail("openIndex", new Error("no root id returned"));
    if (embedding !== undefined) {
      await this.prepareVectors(embedding.dimension);
      await this.adoptIdentity(rootId, embedding);
    }
    return new PostgresMemoryIndexSession(this.sessionBackend(), rootId, embedding?.dimension);
  }

  /** pgvector, the vector table and (with `"hnsw"`) the index for `dimension`, once per store. */
  private prepareVectors(dimension: number): Promise<AnnIndexPlan | undefined> {
    let pending = this.vectorReady.get(dimension);
    if (pending === undefined) {
      pending = this.withClient("openIndex", async (client) => {
        await ensureVectorExtension(client, this.schemaName);
        await applyMigrations(
          client,
          this.schemaName,
          this.quotedSchema,
          MEMORY_INDEX_VECTOR_TRACK,
        );
        const plan = this.wantsAnnIndex
          ? hnswPlan(dimension, `memory_index_embeddings_hnsw_${String(dimension)}`)
          : undefined;
        if (plan === undefined) return undefined;
        await buildHnswIndex(client, this.schemaName, {
          lockScope: "migrate:memory_index_vectors:hnsw",
          table: `${this.quotedSchema}.memory_index_embeddings`,
          plan,
          distance: "l2",
          predicate: `dimension = ${String(dimension)}`,
        });
        this.iterativeScan = await hasIterativeScan(client);
        return plan;
      });
      this.vectorReady.set(dimension, pending);
      pending.catch(() => this.vectorReady.delete(dimension));
    }
    return pending;
  }

  /** Record `identity` for the root; a different one recorded before drops the root's vectors. */
  private async adoptIdentity(
    rootId: string,
    identity: MemoryIndexEmbeddingIdentity,
  ): Promise<void> {
    await this.transaction("openIndex", async (client) => {
      const { rows } = await client.query(
        `SELECT embedding_provider, embedding_model, embedding_dimension FROM ${this.quotedSchema}.memory_index_roots ` +
          "WHERE root_id = $1 FOR UPDATE",
        [rootId],
      );
      const current = rows[0] as
        | {
            embedding_provider: string | null;
            embedding_model: string | null;
            embedding_dimension: number | null;
          }
        | undefined;
      const same =
        current?.embedding_provider === identity.providerId &&
        current.embedding_model === identity.model &&
        current.embedding_dimension === identity.dimension;
      if (same) return;
      await client.query(
        `DELETE FROM ${this.quotedSchema}.memory_index_embeddings WHERE root_id = $1`,
        [rootId],
      );
      await client.query(
        `UPDATE ${this.quotedSchema}.memory_index_roots SET embedding_provider = $2, embedding_model = $3, ` +
          "embedding_dimension = $4 WHERE root_id = $1",
        [rootId, identity.providerId, identity.model, identity.dimension],
      );
    });
  }

  private async nearest(
    rootId: string,
    dimension: number,
    vector: ReadonlyArray<number>,
    limit: number,
  ): Promise<MemoryIndexVectorMatch[]> {
    const plan = await this.prepareVectors(dimension);
    const values = [rootId, vectorLiteral(vector), limit];
    const toMatch = (row: { chunk_id: string; distance: number }): MemoryIndexVectorMatch => ({
      chunkId: Number(row.chunk_id),
      distance: Number(row.distance),
    });
    if (plan === undefined) {
      const rows = await this.query<{ chunk_id: string; distance: number }>(
        "searchIndex",
        nearestChunksSql(this.quotedSchema, dimension),
        values,
      );
      return rows.map(toMatch);
    }
    // In its own transaction, so `SET LOCAL` applies to this query alone and never leaks into a
    // pooled connection.
    return this.transaction("searchIndex", async (client) => {
      await client.query(`SET LOCAL hnsw.ef_search = ${String(this.efSearch)}`);
      if (this.iterativeScan) await client.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
      const { rows } = await client.query(
        nearestChunksSql(this.quotedSchema, dimension, plan),
        values,
      );
      return (rows as Array<{ chunk_id: string; distance: number }>).map(toMatch);
    });
  }

  private sessionBackend(): SessionBackend {
    return {
      quotedSchema: this.quotedSchema,
      run: (operation, text, values) => this.query(operation, text, values),
      inTransaction: (operation, body) => this.transaction(operation, body),
      nearest: (rootId, dimension, vector, limit) => this.nearest(rootId, dimension, vector, limit),
      invalidVector: (operation, message) => this.fail(operation, new Error(message)),
    };
  }
}
