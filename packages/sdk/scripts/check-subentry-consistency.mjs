#!/usr/bin/env node
// Sub-entry consistency gate — B-101.
//
// Publishing a new `loopzero-sdk` sub-entry needs THREE coordinated edits:
// `package.json` `exports`, `tsup.config.ts` `entry` and `tsconfig.tools-dts.json` `include`.
// Measured 2026-08-19 (B-101): only the `tsup.config.ts` entry fails fast when it is missing
// (nothing to import — the JS file is never emitted). Omitting `tsconfig.tools-dts.json`
// `include` broke NOTHING visible — the JS still emits,
// `tsc --noEmit` passes, the full suite passes — and the only gate that notices is
// `publint`, roughly ten minutes into the pre-push chain (`pnpm -w run validate`),
// on whoever pushes next.
//
// This script closes that gap by deriving the expected sub-entry set from
// `package.json` `exports` — the source of truth for what is actually published —
// and asserting the other two files agree, BEFORE any build runs. It is wired
// into the root `check` script (fast, pre-commit-level), not `validate`
// (~10-minute, pre-push-level): see root `package.json`.
//
// Every entry is checked the same way: since 2026-12-12 no entry goes through tsup's own
// declaration path, so none is exempt from the tsconfig check. The `.d.cts` side used to be a
// fourth hand-kept list (`scripts/mirror-dts-to-cts.mjs`); since #20 the declaration emitter
// derives it from `exports` (tools/declaration-emit/commonjs-mirror.mjs), so there is nothing
// left here to keep in sync.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SDK_ROOT = join(HERE, "..");

const TOP_ENTRY_START = /\bentry:\s*\{/;

/**
 * Parse `key: "value"` pairs out of the FIRST brace-delimited block whose opening
 * matches `blockStartRegex`. Line comments are stripped first so a docblock
 * mentioning `foo: "bar"` in prose cannot be mistaken for a real entry.
 *
 * @param {string} src
 * @param {RegExp} blockStartRegex - must end by matching the block's opening `{`
 * @returns {Record<string, string>}
 */
export function parseEntryBlock(src, blockStartRegex) {
  const stripped = src.replace(/\/\/[^\n]*/g, "");
  const m = blockStartRegex.exec(stripped);
  if (!m) return {};
  let depth = 1;
  let i = m.index + m[0].length;
  while (depth > 0 && i < stripped.length) {
    if (stripped[i] === "{") depth++;
    else if (stripped[i] === "}") depth--;
    i++;
  }
  const body = stripped.slice(m.index + m[0].length, i - 1);
  /** @type {Record<string, string>} */
  const entries = {};
  for (const em of body.matchAll(/["']?([\w./-]+)["']?\s*:\s*["']([^"']+)["']/g)) {
    entries[em[1]] = em[2];
  }
  return entries;
}

/**
 * Core check — pure function, no filesystem access, so it is directly unit-testable.
 *
 * @param {object} args
 * @param {Record<string, any>} args.exportsMap - package.json `exports`
 * @param {string} args.tsupSrc - tsup.config.ts source text
 * @param {string[]} args.tsconfigInclude - tsconfig.tools-dts.json `include`
 * @returns {{ exportPath: string, entryKey: string, missing: string[] }[]}
 */
/** Extracts the `dist/`-relative `.d.cts` entry key an export declares, or `undefined`. */
function entryKeyOf(exportPath, condition) {
  if (exportPath === "./package.json") return undefined;
  const requireTypes = condition?.require?.types;
  if (typeof requireTypes !== "string" || !requireTypes.startsWith("./dist/")) return undefined;
  if (!requireTypes.endsWith(".d.cts")) return undefined;
  return requireTypes.slice("./dist/".length, -".d.cts".length);
}

/** `true` when `tsconfigInclude` covers `expectedSrc`, literally or via an `"X/**\/*"` glob. */
function isCoveredByTsconfig(tsconfigInclude, expectedSrc) {
  return tsconfigInclude.some((inc) => {
    if (inc === expectedSrc) return true;
    const globMatch = /^(.*)\/\*\*\/\*$/.exec(inc);
    return globMatch !== null && expectedSrc.startsWith(`${globMatch[1]}/`);
  });
}

/** The missing-file messages for one sub-entry, given the two parsed config sources. */
function missingFor(entryKey, { topEntry, tsconfigInclude }) {
  const expectedSrc = `src/${entryKey}.ts`;
  const missing = [];

  if (!(entryKey in topEntry)) {
    missing.push(`tsup.config.ts: entry["${entryKey}"] (expected "${expectedSrc}")`);
  }

  if (!isCoveredByTsconfig(tsconfigInclude, expectedSrc)) {
    missing.push(`tsconfig.tools-dts.json: include "${expectedSrc}" (or a covering "X/**/*" glob)`);
  }

  return missing;
}

export function checkSubentryConsistency({ exportsMap, tsupSrc, tsconfigInclude }) {
  const config = {
    topEntry: parseEntryBlock(tsupSrc, TOP_ENTRY_START),
    tsconfigInclude,
  };

  const problems = [];
  for (const [exportPath, condition] of Object.entries(exportsMap)) {
    const entryKey = entryKeyOf(exportPath, condition);
    if (entryKey === undefined) continue;

    const missing = missingFor(entryKey, config);
    if (missing.length > 0) problems.push({ exportPath, entryKey, missing });
  }

  return problems;
}

// ---- CLI wrapper ----
async function main() {
  const pkg = JSON.parse(readFileSync(join(SDK_ROOT, "package.json"), "utf8"));
  const tsupSrc = readFileSync(join(SDK_ROOT, "tsup.config.ts"), "utf8");
  const tsconfigDts = JSON.parse(readFileSync(join(SDK_ROOT, "tsconfig.tools-dts.json"), "utf8"));

  const problems = checkSubentryConsistency({
    exportsMap: pkg.exports ?? {},
    tsupSrc,
    tsconfigInclude: tsconfigDts.include ?? [],
  });

  if (problems.length === 0) {
    console.log(
      `✓ sub-entry consistency: ${Object.keys(pkg.exports ?? {}).length - 1} exports agree ` +
        "across tsup.config.ts and tsconfig.tools-dts.json.",
    );
    process.exit(0);
  }

  console.error(`✗ sub-entry consistency FAILED — ${problems.length} export(s) out of sync:\n`);
  for (const p of problems) {
    console.error(`  ${p.exportPath} (dist/${p.entryKey}.d.cts):`);
    for (const item of p.missing) console.error(`    - ${item}`);
  }
  console.error(
    "\nA new package.json `exports` sub-entry needs matching edits in both of the " +
      "files above, or it publishes a broken CJS types condition that only `publint` " +
      "catches, ~10 minutes into `pnpm -w run validate`.",
  );
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
