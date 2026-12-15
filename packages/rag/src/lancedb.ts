/**
 * A vector store over LanceDB: a directory on disk, or an object store it knows.
 *
 * Public from the `loopzero-rag/lancedb` sub-path, so the main entry does not need the package.
 */
import { type Connection, connect, type Table } from "@lancedb/lancedb";
import type {
  VectorFilter,
  VectorMatch,
  VectorMetadataValue,
  VectorQuery,
  VectorRecord,
  VectorStore,
} from "loopzero-sdk";
import { ConfigurationError } from "loopzero-sdk/errors";
import { checkDimension, DEFAULT_LIMIT } from "./internal/vectors.js";

export interface LanceVectorStoreOptions {
  /** Where the tables are: a directory, or a URI LanceDB takes. Each index is one table. */
  uri: string;
}

/** What LanceDB takes in a table name. */
const TABLE_NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * One row. Metadata keys differ between records and columns do not, so each pair is also an entry
 * of `pairs`, which is what a filter looks in.
 */
interface Row extends Record<string, unknown> {
  id: string;
  vector: number[];
  text: string;
  metadata: string;
  pairs: string[];
}

function pair(key: string, value: VectorMetadataValue): string {
  return JSON.stringify([key, value]);
}

function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function rowOf({ id, vector, text, metadata = {} }: VectorRecord): Row {
  // Never empty, because LanceDB reads the type of a new column from its first value.
  const pairs = ["", ...Object.entries(metadata).map(([key, value]) => pair(key, value))];
  return { id, vector: [...vector], text, metadata: JSON.stringify(metadata), pairs };
}

function predicateOf(filter: VectorFilter): string {
  return Object.entries(filter)
    .map(([key, wanted]) => {
      const pairs = [wanted].flat().map((value) => literal(pair(key, value)));
      return pairs.length === 0 ? "false" : `array_has_any(pairs, [${pairs.join(", ")}])`;
    })
    .join(" AND ");
}

async function dimensionOf(table: Table): Promise<number> {
  const schema = await table.schema();
  const type = schema.fields.find(({ name }) => name === "vector")?.type as { listSize?: number };
  return type.listSize ?? 0;
}

class LanceVectorStore implements VectorStore {
  private connection: Promise<Connection> | undefined;

  constructor(private readonly uri: string) {}

  private connected(): Promise<Connection> {
    this.connection ??= connect(this.uri);
    this.connection.catch(() => {
      this.connection = undefined;
    });
    return this.connection;
  }

  private async table(index: string): Promise<Table | undefined> {
    if (!TABLE_NAME.test(index)) {
      throw new ConfigurationError(
        `LanceDB index ${JSON.stringify(index)}: a name may have letters, digits, "_", "." and "-"`,
        { code: "invalid_vector_index_name" },
      );
    }
    const connection = await this.connected();
    const names = await connection.tableNames({ startAfter: undefined, limit: 10_000 });
    return names.includes(index) ? connection.openTable(index) : undefined;
  }

  async upsert(index: string, records: readonly VectorRecord[]): Promise<void> {
    const table = await this.table(index);
    const [first] = records;
    if (first === undefined) return;
    const dimension = table === undefined ? first.vector.length : await dimensionOf(table);
    for (const { vector } of records) checkDimension(index, dimension, vector);
    // The last record of an id wins. LanceDB refuses two for one row.
    const rows = [...new Map(records.map((record) => [record.id, rowOf(record)])).values()];
    if (table === undefined) {
      await (await this.connected()).createTable(index, rows);
      return;
    }
    await table.mergeInsert("id").whenMatchedUpdateAll().whenNotMatchedInsertAll().execute(rows);
  }

  async query(
    index: string,
    { vector, limit = DEFAULT_LIMIT, filter = {} }: VectorQuery,
  ): Promise<VectorMatch[]> {
    const table = await this.table(index);
    if (table === undefined) return [];
    checkDimension(index, await dimensionOf(table), vector);
    const search = table
      .vectorSearch([...vector])
      .distanceType("cosine")
      .limit(limit);
    const predicate = predicateOf(filter);
    const rows = await (predicate === "" ? search : search.where(predicate)).toArray();
    return rows.map((row) => ({
      id: row.id,
      score: 1 - row._distance,
      text: row.text,
      metadata: JSON.parse(row.metadata),
    }));
  }

  async delete(index: string, ids: readonly string[]): Promise<void> {
    const table = await this.table(index);
    if (table === undefined || ids.length === 0) return;
    await table.delete(`id IN (${ids.map(literal).join(", ")})`);
  }

  async deleteIndex(index: string): Promise<void> {
    if ((await this.table(index)) !== undefined) await (await this.connected()).dropTable(index);
  }
}

export function createLanceVectorStore({ uri }: LanceVectorStoreOptions): VectorStore {
  return new LanceVectorStore(uri);
}
