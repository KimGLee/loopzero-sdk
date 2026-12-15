#!/usr/bin/env node
// Runs at the end of `loopzero-sdk`'s build: writes the two generated references that ship in the
// package (`docs/harness-capability-map.md`, `docs/error-codes.md`). Neither is committed.
//
// The capability map covers every published workspace package, and those build AFTER the SDK
// (they import it). A standalone SDK build therefore builds any sibling whose declarations are
// missing first; under turbo they are rebuilt (or restored from cache) later, which is harmless.
//
// Harmless, but not free. On a clean CI runner that first pass builds all thirteen siblings one
// at a time inside `loopzero-sdk#build`, and turbo then builds them again in parallel: measured on
// run 48882424749, `loopzero-sdk#build` took 181 s of a 258 s `pnpm build`. CI therefore sets
// LOOPZERO_SDK_DOCS=defer for `pnpm build`, which skips this script, and runs it once more after
// every package is built, when nothing is missing. The two files come out of the same generators
// over the same declarations. The variable is part of the turbo hash of `loopzero-sdk#build`
// (turbo.json), so a cached build that skipped the docs is never restored into one that expects
// them.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { declaredEntries, ROOT } from "./lib/published-entries.mjs";

if (process.env.LOOPZERO_SDK_DOCS === "defer") {
  console.log(
    "[build-sdk-docs] LOOPZERO_SDK_DOCS=defer: skipped; run `node tools/build-sdk-docs.mjs` after the build",
  );
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));

function run(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const missing = new Set(
  declaredEntries({ condition: "import" })
    .filter((e) => !existsSync(e.typesAbs))
    .map((e) => e.pkg),
);
missing.delete("loopzero-sdk");
if (missing.size > 0) {
  // With its dependencies: a new package that uses a sibling would otherwise compile against the
  // declarations that sibling had at its last build. The SDK is the build this script ends.
  run("pnpm", [
    "--workspace-concurrency=1",
    ...[...missing].flatMap((n) => ["--filter", `${n}...`]),
    "--filter",
    "!loopzero-sdk",
    "run",
    "build",
  ]);
}
run("node", [join(here, "generate-error-codes.mjs")]);
run("node", [join(here, "generate-capability-map.mjs")]);
