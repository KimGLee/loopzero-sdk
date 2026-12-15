import type {
  VectorFilter,
  VectorMatch,
  VectorMetadataValue,
  VectorQuery,
  VectorRecord,
  VectorStore,
} from "loopzero-sdk";
import { ConfigurationError } from "loopzero-sdk/errors";

import { VECTOR_TRACK } from "./internal/family-tracks.js";
import { vectorLiteral } from "./internal/memory-queries.js";
import { applyMigrations } from "./internal/migrations.js";
import type { PostgresPoolClient } from "./internal/pool.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";
import { ensureVectorExtension } from "./internal/vector-extension.js";
import {
  type AnnIndexPlan,
  annExpression,
  buildHnswIndex,
  hasIterativeScan,
  hnswPlan,
} from "./internal/vector-index.js";

/**
 * Options for {@link PostgresVectorStore}: where to connect, plus how vectors are searched.
 *
 * @public
 */
export interface PostgresVectorStoreOptions extends PostgresConnectionOptions {
  /**
   * `"hnsw"` (the default) builds a pgvector HNSW index for each named index, over `vector` up to
   * 2,000 dimensions and over `halfvec` up to 4,000; above that the search stays exact. `"exact"`
   * compares every vector of the index.
   */
  readonly vectorIndex?: "hnsw" | "exact";
  /** The HNSW candidate list per search (`hnsw.ef_search`), 1..1000. Default 100. */
  readonly efSearch?: number;
}

/** One named index: its row, and the dimension its first record gave it. */
interface IndexRow {
  readonly index_id: string;
  readonly dimension: number;
}

interface MatchRow {
  readonly record_id: string;
  readonly text: string;
  readonly metadata: Record<string, VectorMetadataValue>;
  readonly score: number;
}

const DEFAULT_LIMIT = 10;
const DEFAULT_EF_SEARCH = 100;

function checkDimension(index: string, expected: number, vector: readonly number[]): void {
  if (vector.length === expected && expected > 0 && vector.every(Number.isFinite)) return;
  throw new ConfigurationError(
    `vector index ${index} takes ${String(expected)} finite numbers, got ${String(vector.length)}`,
    { code: "vector_dimension_mismatch" },
  );
}

/** One condition per key. Its parameters go to the end of `values`. */
function filterSql(filter: VectorFilter, values: unknown[]): string {
  return Object.entries(filter)
    .map(([key, wanted]) => {
      values.push(
        key,
        [wanted].flat().map((value) => JSON.stringify(value)),
      );
      const last = values.length;
      return ` AND metadata -> $${String(last - 1)} = ANY($${String(last)}::jsonb[])`;
    })
    .join("");
}

/** The tables. Apart from the store, whose `query` is the contract's and not a statement. */
class VectorTables extends PostgresStoreBase {
  private readonly wantsAnnIndex: boolean;
  private readonly efSearch: number;
  private iterativeScan = false;

  constructor({ vectorIndex, efSearch, ...connection }: PostgresVectorStoreOptions) {
    super("PostgresVectorStore", connection, []);
    this.wantsAnnIndex = vectorIndex !== "exact";
    this.efSearch = efSearch ?? DEFAULT_EF_SEARCH;
    if (!Number.isInteger(this.efSearch) || this.efSearch < 1 || this.efSearch > 1000) {
      throw new ConfigurationError(
        `PostgresVectorStore efSearch must be an integer from 1 to 1000, got ${String(efSearch)}`,
      );
    }
  }

  protected override async migrate(client: PostgresPoolClient): Promise<void> {
    await ensureVectorExtension(client, this.schemaName);
    await applyMigrations(client, this.schemaName, this.quotedSchema, VECTOR_TRACK);
    this.iterativeScan = await hasIterativeScan(client);
  }

  private planOf({ index_id: id, dimension }: IndexRow): AnnIndexPlan | undefined {
    return this.wantsAnnIndex ? hnswPlan(dimension, `vector_records_hnsw_${id}`) : undefined;
  }

  async find(name: string): Promise<IndexRow | undefined> {
    const [row] = await this.query<IndexRow>(
      "searchVectors",
      `SELECT index_id, dimension FROM ${this.quotedSchema}.vector_indexes WHERE name = $1`,
      [name],
    );
    return row;
  }

  /** The index `name`, made with `dimension` unless another writer made it first. */
  async open(name: string, dimension: number): Promise<IndexRow> {
    const [row] = await this.query<IndexRow>(
      "writeVectors",
      `INSERT INTO ${this.quotedSchema}.vector_indexes (name, dimension) VALUES ($1, $2) ` +
        "ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING index_id, dimension",
      [name, dimension],
    );
    if (row === undefined) this.fail("writeVectors", new Error("no index row returned"));
    const plan = this.planOf(row);
    if (plan === undefined) return row;
    await this.withClient("writeVectors", (client) =>
      buildHnswIndex(client, this.schemaName, {
        lockScope: "migrate:vectors:hnsw",
        table: `${this.quotedSchema}.vector_records`,
        plan,
        distance: "cosine",
        predicate: `index_id = ${row.index_id}`,
      }),
    );
    return row;
  }

  async write({ index_id: id }: IndexRow, records: readonly VectorRecord[]): Promise<void> {
    await this.query(
      "writeVectors",
      `INSERT INTO ${this.quotedSchema}.vector_records (index_id, record_id, text, metadata, embedding) ` +
        "SELECT $1, r.id, r.text, r.metadata::jsonb, r.embedding::vector " +
        "FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS r(id, text, metadata, embedding) " +
        "ON CONFLICT (index_id, record_id) DO UPDATE " +
        "SET text = EXCLUDED.text, metadata = EXCLUDED.metadata, embedding = EXCLUDED.embedding",
      [
        id,
        records.map((record) => record.id),
        records.map(({ text }) => text),
        records.map(({ metadata = {} }) => JSON.stringify(metadata)),
        records.map(({ vector }) => vectorLiteral(vector)),
      ],
    );
  }

  async nearest(
    index: IndexRow,
    { vector, limit = DEFAULT_LIMIT, filter = {} }: VectorQuery,
  ): Promise<MatchRow[]> {
    const plan = this.planOf(index);
    const type = plan?.elementType ?? "vector";
    const column = plan === undefined ? "embedding" : annExpression(plan);
    const distance = `${column} <=> $1::${type}(${String(index.dimension)})`;
    const values: unknown[] = [vectorLiteral(vector), limit];
    // The index id is written out, because a partial index serves a query only when the planner
    // sees its predicate. It comes from BIGSERIAL.
    const select =
      `SELECT record_id, text, metadata, (1 - (${distance}))::float8 AS score ` +
      `FROM ${this.quotedSchema}.vector_records WHERE index_id = ${index.index_id}` +
      `${filterSql(filter, values)} ORDER BY ${distance} LIMIT $2`;
    if (plan === undefined) return this.query<MatchRow>("searchVectors", select, values);
    // In its own transaction, so `SET LOCAL` applies to this query alone and never leaks into a
    // pooled connection.
    return this.transaction("searchVectors", async (client) => {
      await client.query(`SET LOCAL hnsw.ef_search = ${String(this.efSearch)}`);
      if (this.iterativeScan) await client.query("SET LOCAL hnsw.iterative_scan = strict_order");
      const { rows } = await client.query(select, values);
      return rows as MatchRow[];
    });
  }

  async remove(name: string, ids: readonly string[]): Promise<void> {
    await this.query(
      "writeVectors",
      `DELETE FROM ${this.quotedSchema}.vector_records r USING ${this.quotedSchema}.vector_indexes i ` +
        "WHERE i.index_id = r.index_id AND i.name = $1 AND r.record_id = ANY($2::text[])",
      [name, ids],
    );
  }

  /** The row goes with its records, and the HNSW index that served them goes too. */
  async removeIndex(name: string): Promise<void> {
    await this.transaction("writeVectors", async (client) => {
      const { rows } = await client.query(
        `DELETE FROM ${this.quotedSchema}.vector_indexes WHERE name = $1 RETURNING index_id`,
        [name],
      );
      for (const { index_id: id } of rows as IndexRow[]) {
        await client.query(`DROP INDEX IF EXISTS ${this.quotedSchema}."vector_records_hnsw_${id}"`);
      }
    });
  }
}

/**
 * The SDK's `VectorStore` on PostgreSQL with pgvector, so retrieval needs no second database. Vectors
 * of different indexes may have different dimensions.
 *
 * @public
 */
export class PostgresVectorStore implements VectorStore {
  private readonly tables: VectorTables;

  constructor(options: PostgresVectorStoreOptions) {
    this.tables = new VectorTables(options);
  }

  async upsert(index: string, records: readonly VectorRecord[]): Promise<void> {
    const [first] = records;
    if (first === undefined) return;
    const known = await this.tables.find(index);
    const dimension = known?.dimension ?? first.vector.length;
    for (const { vector } of records) checkDimension(index, dimension, vector);
    const row = known ?? (await this.tables.open(index, dimension));
    // Another writer may have made the index in between, with a dimension of its own.
    checkDimension(index, row.dimension, first.vector);
    // The last record of an id wins: one statement cannot write the same row twice.
    const unique = new Map(records.map((record) => [record.id, record]));
    await this.tables.write(row, [...unique.values()]);
  }

  async query(index: string, query: VectorQuery): Promise<VectorMatch[]> {
    const row = await this.tables.find(index);
    if (row === undefined) return [];
    checkDimension(index, row.dimension, query.vector);
    const matches = await this.tables.nearest(row, query);
    return matches.map(({ record_id: id, text, metadata, score }) => ({
      id,
      score,
      text,
      metadata,
    }));
  }

  delete(index: string, ids: readonly string[]): Promise<void> {
    return this.tables.remove(index, ids);
  }

  deleteIndex(index: string): Promise<void> {
    return this.tables.removeIndex(index);
  }

  /** End the store's own pool, if it opened one. */
  dispose(): Promise<void> {
    return this.tables.dispose();
  }
}
