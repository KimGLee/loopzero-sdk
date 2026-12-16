import { copyFileSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Cache, createLexicalEmbedder } from "../src/index.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A cache opened on a snapshot another process wrote. */
async function reopened(): Promise<Cache> {
  const [first, second] = [0, 1].map(() => mkdtempSync(join(tmpdir(), "cache-reopen-")));
  dirs.push(first as string, second as string);
  const open = (dir: string) =>
    Cache.semantic({ embedder: createLexicalEmbedder(), persistence: { backend: "json", dir } });
  const writer = open(first as string);
  await writer.remember("hello", "world");
  await writer.flush();
  copyFileSync(join(first as string, "global.json"), join(second as string, "global.json"));
  return open(second as string);
}

it("counts the entries on disk right after it is opened", async () => {
  const cache = await reopened();

  expect(cache.stats().entries).toBe(1);
  expect(cache.evictExpired()).toBe(0);
});

it("forgets an entry on disk when cleared right after it is opened", async () => {
  const cache = await reopened();

  await cache.clear();

  expect(await cache.consult("hello")).toEqual({ hit: false });
});
