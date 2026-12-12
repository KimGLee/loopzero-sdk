#!/usr/bin/env node
// Emits a package's declarations with the native TypeScript compiler, then gives every
// `require` condition of its `exports` the `.d.cts` it names.
//
// Run from a package directory, after `tsup` has written the JavaScript:
//
//   node ../../tools/declaration-emit/emit.mjs [--project tsconfig.build.json] [--entry name=src/file.ts ...]
//
// WHY THIS REPLACED TSUP'S `dts`. tsup bundled declarations through rollup-plugin-dts, which ran
// a TypeScript 5 program per package and was the slowest step of the whole build. Measured on
// 2026-12-12 on this machine: `loopzero-sdk`'s eight bundled entries took about 60 s of its 77 s
// build, and each sibling package took 7 to 9 s alone and about 40 s when ten built at once; on the
// 2-core CI runner the build job took 128 to 205 s. TypeScript 7 emits the declarations of the whole
// `loopzero-sdk` source tree in about 1.3 s, and a sibling package in about 0.4 s.
//
// The output is file-per-module, the shape `loopzero-sdk` already published for 26 of its 34
// entries. `tools/dts-surface.mjs` compares the exported surface of every entry before and after
// such a change.
//
// ENTRIES WHOSE NAME IS NOT THEIR FILE. tsup names an output after its entry key, tsc after the
// source file. Where the two differ (`loopzero-sdk-tools` publishes `extract-document` from
// `src/extract-document-entry.ts`, next to a module `src/extract-document.ts`), pass each entry with
// `--entry` and point the tsconfig's `outDir` below `dist`; every entry whose declaration is not
// already at `dist/<name>.d.ts` then gets a one-line file there that re-exports its module. A target
// that would overwrite an emitted declaration fails the build instead.
//
// THE `.d.cts` TREE. Every `require.types` entry gets a `.d.cts`, and so does every module it
// reaches through a relative import, with `./x.js` rewritten to `./x.cjs` so TypeScript reads the
// whole graph as CommonJS. `commonjs-mirror.mjs` says why a byte copy of the entry alone is not
// enough (#20). A `require.types` whose `import.types` was not emitted fails the build, naming the
// entry, rather than publishing a condition that resolves to nothing.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import { commonJsTypedEntries, mirrorCommonJsDeclarations } from "./commonjs-mirror.mjs";

const LABEL = "declaration-emit";

const { values } = parseArgs({
  options: {
    project: { type: "string", default: "tsconfig.build.json" },
    entry: { type: "string", multiple: true, default: [] },
  },
});

const packageDir = process.cwd();
const project = resolve(packageDir, values.project);
if (!existsSync(project)) {
  console.error(`[${LABEL}] ${project}: no such tsconfig`);
  process.exit(2);
}

// Resolved from this workspace, never from the caller's: the caller's `typescript` is 5.x.
const typescriptDir = dirname(createRequire(import.meta.url).resolve("typescript/package.json"));
const typescriptVersion = JSON.parse(
  readFileSync(join(typescriptDir, "package.json"), "utf8"),
).version;
if (!typescriptVersion.startsWith("7.")) {
  console.error(
    `[${LABEL}] resolved typescript ${typescriptVersion} from ${typescriptDir}; this emitter expects 7.x`,
  );
  process.exit(2);
}

const compile = spawnSync(process.execPath, [join(typescriptDir, "bin", "tsc"), "-p", project], {
  cwd: packageDir,
  stdio: "inherit",
});
if (compile.status !== 0) {
  console.error(
    `[${LABEL}] tsc ${typescriptVersion} -p ${values.project} failed in ${packageDir} (status ${compile.status ?? compile.signal})`,
  );
  process.exit(compile.status ?? 1);
}

/** The `outDir` and `rootDir` tsc used, read back through the same compiler. */
function emittedLayout() {
  const shown = spawnSync(
    process.execPath,
    [join(typescriptDir, "bin", "tsc"), "-p", project, "--showConfig"],
    { cwd: packageDir, encoding: "utf8" },
  );
  if (shown.status !== 0) {
    console.error(`[${LABEL}] tsc --showConfig failed: ${shown.stderr || shown.stdout}`);
    process.exit(1);
  }
  const { compilerOptions } = JSON.parse(shown.stdout);
  if (!compilerOptions?.outDir || !compilerOptions?.rootDir) {
    console.error(`[${LABEL}] ${values.project} must set both outDir and rootDir to map --entry`);
    process.exit(2);
  }
  return {
    outDir: resolve(dirname(project), compilerOptions.outDir),
    rootDir: resolve(dirname(project), compilerOptions.rootDir),
  };
}

const DEFAULT_EXPORT = /^export\s+(default\b|\{[^}]*\bdefault\b[^}]*\})/m;

if (values.entry.length > 0) {
  const { outDir, rootDir } = emittedLayout();
  for (const pair of values.entry) {
    const [name, source] = pair.split("=");
    if (!name || !source) {
      console.error(`[${LABEL}] --entry ${pair}: expected name=src/file.ts`);
      process.exit(2);
    }
    const emitted = join(outDir, relative(rootDir, resolve(packageDir, source))).replace(
      /\.ts$/,
      ".d.ts",
    );
    const target = join(packageDir, "dist", `${name}.d.ts`);
    if (emitted === target) continue;
    if (!existsSync(emitted)) {
      console.error(`[${LABEL}] --entry ${pair}: tsc emitted no ${relative(packageDir, emitted)}`);
      process.exit(1);
    }
    if (existsSync(target)) {
      console.error(
        `[${LABEL}] --entry ${pair}: ${relative(packageDir, target)} is an emitted declaration; ` +
          "move the tsconfig outDir below dist so the entry file cannot overwrite it",
      );
      process.exit(1);
    }
    const declaration = readFileSync(emitted, "utf8");
    if (/^export\s*=/m.test(declaration)) {
      console.error(
        `[${LABEL}] --entry ${pair}: \`export =\` cannot be re-exported from an entry file`,
      );
      process.exit(1);
    }
    let specifier = relative(dirname(target), emitted).replace(/\.d\.ts$/, ".js");
    if (!specifier.startsWith(".")) specifier = `./${specifier}`;
    const lines = [`export * from "${specifier}";`];
    if (DEFAULT_EXPORT.test(declaration)) lines.push(`export { default } from "${specifier}";`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${lines.join("\n")}\n`);
  }
}

const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
const { written, problems } = mirrorCommonJsDeclarations({
  packageDir,
  entries: commonJsTypedEntries(packageDir, manifest.exports),
});
if (problems.length > 0) {
  console.error(
    `[${LABEL}] ${manifest.name}: ${problems.length} problem(s) writing the CommonJS declarations:`,
  );
  for (const line of problems) console.error(`  ${line}`);
  process.exit(1);
}
console.log(`[${LABEL}] ${manifest.name}: tsc ${typescriptVersion}, ${written} .d.cts written`);
