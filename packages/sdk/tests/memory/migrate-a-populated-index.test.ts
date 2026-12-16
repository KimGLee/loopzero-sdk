import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { Memory, migrateSqliteToLance } from "../../src/index.js";
import { isLanceAvailable } from "../../src/internal/memory/lance-index.js";
import { createTempWorkspace } from "../helpers/temp-workspace.js";

const embedding = { provider: "openai", model: "text-embedding-3-small" } as const;

/** One axis per letter, so each text is nearest to itself. */
function vectorOf(text: string): number[] {
  const vector = new Array<number>(1536).fill(0);
  for (const letter of text) {
    const axis = letter.charCodeAt(0) % 1536;
    vector[axis] = (vector[axis] ?? 0) + 1;
  }
  return vector;
}

async function setup() {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const { input } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { input: string[] };
    const data = [input].flat().map((text, index) => ({ index, embedding: vectorOf(text) }));
    res.end(JSON.stringify({ data }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const workspace = await createTempWorkspace();
  vi.stubEnv("OPENAI_API_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("OPENAI_API_KEY", "local");
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    server.close();
    await workspace.cleanup();
  });
  const { cwd } = workspace;
  const root = join(cwd, ".loopzero", "memory");
  await mkdir(join(root, "notes"), { recursive: true });
  await writeFile(join(root, "MEMORY.md"), "My favorite color is green.");
  await writeFile(join(root, "notes", "pets.md"), "The cat is called Zazzle.");
  const index = await Memory.openIndex({ cwd });
  await index.sync();
  await index.close();
  return { cwd, root };
}

describe("migrateSqliteToLance on an index the SDK wrote", () => {
  it.skipIf(!isLanceAvailable())("opens with the embedding it was given", async () => {
    const { cwd } = await setup();

    const result = await migrateSqliteToLance({ cwd, embedding, logger: () => {} });

    expect(result).toMatchObject({ countSqlite: 2, countLance: 2, committed: true });
    const lance = await Memory.openIndex({ cwd, backend: "lance", embedding });
    onTestFinished(() => lance.close());
    const [hit] = await lance.search("The cat is called Zazzle.");
    expect(hit).toMatchObject({
      snippet: "The cat is called Zazzle.",
      source: "memory",
      citation: expect.stringMatching(/pets\.md:1-1$/),
    });
  });

  it("asks for the embedding before it writes anything", async () => {
    const { cwd, root } = await setup();

    await expect(migrateSqliteToLance({ cwd, logger: () => {} })).rejects.toMatchObject({
      code: "lance_requires_embedding",
    });
    expect(existsSync(join(root, "lance-new"))).toBe(false);
  });
});
