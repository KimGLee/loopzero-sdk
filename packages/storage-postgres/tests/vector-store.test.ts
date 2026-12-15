/**
 * What `PostgresVectorStore` does beyond the `VectorStore` contract, against a real pgvector (see
 * `_postgres.ts`). The contract itself runs in `loopzero-rag`, over every store.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { PostgresVectorStore, type PostgresVectorStoreOptions } from "../src/index.js";
import { adminQuery, dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

const open: PostgresVectorStore[] = [];

function storeOn(
  schemaName: string,
  options: PostgresVectorStoreOptions = {},
): PostgresVectorStore {
  const store = new PostgresVectorStore({ connectionString: PG_URL, schemaName, ...options });
  open.push(store);
  return store;
}

afterEach(async () => {
  for (const store of open.splice(0)) await store.dispose();
});
afterAll(dropCreatedSchemas);

describe.skipIf(NO_PG)("PostgresVectorStore", () => {
  it("finds a rare filter value far from the query", async () => {
    const store = storeOn(freshSchemaName("vectors"), { efSearch: 1 });
    const near = Array.from({ length: 300 }, (_, n) => ({
      id: `near-${n}`,
      vector: [1, n / 10_000],
      text: "common",
      metadata: { owner: "many" },
    }));
    await store.upsert("docs", near);
    await store.upsert("docs", [
      { id: "far", vector: [-1, 0], text: "rare", metadata: { owner: "one" } },
    ]);

    const matches = await store.query("docs", { vector: [1, 0], filter: { owner: "one" } });

    expect(matches.map(({ id }) => id)).toEqual(["far"]);
  });

  it("removes the index's own HNSW index with it", async () => {
    const schema = freshSchemaName("vectors");
    const store = storeOn(schema);
    await store.upsert("docs", [{ id: "a", vector: [1, 0], text: "a" }]);
    const indexes = () =>
      adminQuery(
        "SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname LIKE 'vector_records_hnsw%'",
        [schema],
      );
    const before = await indexes();

    await store.deleteIndex("docs");

    expect(before.rows).toHaveLength(1);
    expect((await indexes()).rows).toHaveLength(0);
  });

  it("lets two writers create the same index at once", async () => {
    const schema = freshSchemaName("vectors");
    const record = (id: string) => [{ id, vector: [1, 0], text: id }];

    await Promise.all([
      storeOn(schema).upsert("docs", record("a")),
      storeOn(schema).upsert("docs", record("b")),
    ]);

    expect(await storeOn(schema).query("docs", { vector: [1, 0] })).toHaveLength(2);
  });
});

describe("PostgresVectorStore options", () => {
  it("refuses an efSearch pgvector would refuse", () => {
    expect(
      () => new PostgresVectorStore({ connectionString: "postgres://x", efSearch: 0 }),
    ).toThrow("efSearch must be an integer from 1 to 1000");
  });
});
