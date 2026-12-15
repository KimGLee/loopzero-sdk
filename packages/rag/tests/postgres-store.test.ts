/**
 * `PostgresVectorStore` against a real pgvector, under the contract the other stores meet. Runs when
 * `LOOPZERO_PG_CONTRACT_URL` names a server, as the tests of `loopzero-storage-postgres` do. They
 * cover what only PostgreSQL has.
 */
import { randomBytes } from "node:crypto";
import { PostgresVectorStore } from "loopzero-storage-postgres";
import pg from "pg";
import { afterAll, afterEach, describe } from "vitest";
import { describeVectorStore } from "./vector-store-contract.js";

const connectionString = (process.env.LOOPZERO_PG_CONTRACT_URL ?? "").trim();
const schemas: string[] = [];
const open: PostgresVectorStore[] = [];

function storeWith(vectorIndex: "hnsw" | "exact"): PostgresVectorStore {
  const schemaName = `contract_rag_${randomBytes(5).toString("hex")}`;
  schemas.push(schemaName);
  const store = new PostgresVectorStore({ connectionString, schemaName, vectorIndex });
  open.push(store);
  return store;
}

afterEach(async () => {
  for (const store of open.splice(0)) await store.dispose();
});

afterAll(async () => {
  if (schemas.length === 0) return;
  const client = new pg.Client({ connectionString });
  await client.connect();
  for (const name of schemas.splice(0))
    await client.query(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
  await client.end();
});

describe.skipIf(connectionString === "")("loopzero-storage-postgres", () => {
  describeVectorStore("pgvector with an HNSW index", async () => storeWith("hnsw"));
  describeVectorStore("pgvector with an exact scan", async () => storeWith("exact"));
});
