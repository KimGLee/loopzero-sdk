import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { ROOT } from "./lockfile-versions.mts";

/**
 * Opens an in-memory database with the better-sqlite3 that each consuming package installs, in a
 * child process, on the Node that runs this suite. CI runs it on the engines floor (22.19).
 *
 * A prebuilt binary compiled for a newer N-API than Node implements is not rejected with an error:
 * better-sqlite3 13, which needs N-API 10, crashed Node 22.12 (N-API 9) with SIGSEGV on the first
 * `new Database()`. In the SDK suite that call happens in `vitest.setup.ts` (the native bindings
 * preflight), so every vitest fork died before running a test and the only output was "Worker
 * exited unexpectedly", once per file. Node 22.19 implements N-API 10.
 *
 * The child process is what makes the failure readable: an in-process load would kill the worker
 * running this test the same way. A non-zero status or a signal here means the dev install of
 * better-sqlite3 cannot load on this Node, and the version in that package's devDependencies has
 * to change (or the engines floor has to rise) before the suites can run.
 */
const CONSUMERS = ["packages/sdk", "packages/sdk-memory", "packages/sdk-peer-integration-tests"];

const OPEN_IN_MEMORY = `
const { createRequire } = require("node:module");
const load = createRequire(process.argv[1] + "/package.json");
const Database = load("better-sqlite3");
const db = new Database(":memory:");
const row = db.prepare("select 1 as one").get();
db.close();
process.stdout.write(JSON.stringify({ one: row.one, version: load("better-sqlite3/package.json").version }));
`;

describe("better-sqlite3 loads on the running Node", () => {
  it.each(CONSUMERS)("%s opens an in-memory database in a child process", (consumer) => {
    const result = spawnSync(process.execPath, ["-e", OPEN_IN_MEMORY, resolve(ROOT, consumer)], {
      encoding: "utf8",
      timeout: 30_000,
    });

    const outcome = {
      node: process.version,
      napi: process.versions.napi,
      status: result.status,
      signal: result.signal,
      stderr: result.stderr.trim().slice(0, 2000),
    };
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 0, signal: null });
    expect(JSON.parse(result.stdout)).toMatchObject({ one: 1 });
  });
});
