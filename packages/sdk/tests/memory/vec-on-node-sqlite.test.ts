import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { openMemoryDb } from "../../src/internal/memory/index-db.js";
import { loadSqliteVecExtension } from "../../src/internal/memory/sqlite-vec-loader.js";
import { _setDriverLoadersForTests } from "../../src/internal/persistence/sqlite-open.js";

const dirs: string[] = [];
afterEach(() => {
  _setDriverLoadersForTests(undefined);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("sqlite-vec loads into a memory index opened with node:sqlite", async () => {
  _setDriverLoadersForTests({
    betterSqlite3: () => Promise.reject(new Error("Cannot find package 'better-sqlite3'")),
  });
  const dir = mkdtempSync(join(tmpdir(), "memory-vec-"));
  dirs.push(dir);
  const db = await openMemoryDb({ filePath: join(dir, "memory.sqlite"), recoverCorrupt: false });
  try {
    await loadSqliteVecExtension(db);

    const row = (db.prepare("select vec_version() as version") as { get(): unknown }).get();
    expect(row).toMatchObject({ version: expect.stringMatching(/^v/) });
  } finally {
    db.close();
  }
});
