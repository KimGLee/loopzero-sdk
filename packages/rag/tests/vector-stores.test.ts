import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createInMemoryVectorStore } from "../src/index.js";
import { createLanceVectorStore } from "../src/lancedb.js";
import { describeVectorStore } from "./vector-store-contract.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "rag-lance-"));
  dirs.push(dir);
  return dir;
}

describeVectorStore("memory", async () => createInMemoryVectorStore());
describeVectorStore("LanceDB", async () => createLanceVectorStore({ uri: await tempDir() }));

describe("createLanceVectorStore", () => {
  it("finds what another store wrote to the same directory", async () => {
    const uri = await tempDir();
    await createLanceVectorStore({ uri }).upsert("docs", [{ id: "a", vector: [1, 0], text: "a" }]);

    const matches = await createLanceVectorStore({ uri }).query("docs", { vector: [1, 0] });

    expect(matches.map(({ id }) => id)).toEqual(["a"]);
  });

  it("refuses an index name LanceDB cannot have", async () => {
    const store = createLanceVectorStore({ uri: await tempDir() });

    await expect(store.query("../up", { vector: [1] })).rejects.toMatchObject({
      code: "invalid_vector_index_name",
    });
  });
});
