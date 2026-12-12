#!/usr/bin/env node
// Runs one CI group of the root `quality` script, so CI can spread the quality gates over
// parallel jobs without keeping a second list of them.
//
// The list of gates stays in one place, the `quality` script in package.json. This file only
// decides which job runs which of them: each name in ISOLATED_GATES gets a job of its own,
// because it takes most of the wall clock, and the group `rest` runs everything else.
// A gate added to `quality` therefore lands in `rest` without anyone touching CI, and a gate
// named here that `quality` no longer runs is an error rather than a silent no-op.
//
// Usage: node tools/run-quality-group.mjs <dts-typechecks | consumer-types | rest>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// `consumer-types` packs and installs every package, so it gets its own job as well.
const ISOLATED_GATES = ["quality:dts-typechecks", "quality:consumer-types"];

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const qualityScript = packageJson.scripts?.quality ?? "";
const tokens = qualityScript.split(/\s+/).filter(Boolean);

if (tokens[0] !== "run-p") {
  throw new Error(
    `package.json "quality" must start with run-p for this runner to split it, got: ${qualityScript}`,
  );
}

const runnerFlags = tokens.slice(1).filter((token) => token.startsWith("-"));
const gates = tokens.slice(1).filter((token) => !token.startsWith("-"));

for (const isolated of ISOLATED_GATES) {
  if (!gates.includes(isolated)) {
    throw new Error(
      `${isolated} is isolated in tools/run-quality-group.mjs but package.json "quality" no longer runs it. Update ISOLATED_GATES and the CI matrix together.`,
    );
  }
}

const group = process.argv[2];
let selected;
if (group === "rest") {
  selected = gates.filter((gate) => !ISOLATED_GATES.includes(gate));
} else if (ISOLATED_GATES.includes(`quality:${group}`)) {
  selected = [`quality:${group}`];
} else {
  throw new Error(
    `unknown quality group "${group}"; expected "rest" or one of ${ISOLATED_GATES.join(", ")}`,
  );
}

console.log(`quality group ${group}: ${selected.join(" ")}`);
const result = spawnSync("pnpm", ["exec", "run-p", ...runnerFlags, ...selected], {
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
