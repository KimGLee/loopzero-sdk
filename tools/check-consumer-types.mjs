#!/usr/bin/env node
// Consumer type gate: the packed packages typecheck in a CommonJS and in an ES module project,
// with `skipLibCheck: false`, under `node16` and `bundler` resolution (#20).
//
// `quality:dts-typechecks` compiles the declarations inside this workspace with `module: esnext`,
// where TypeScript does not track whether a file is CommonJS or an ES module. So it could not see
// what 0.5.0 shipped: a `.d.cts` entry re-exporting per-module `.d.ts` files, which a `"type":
// "module"` package makes ES modules. A CommonJS consumer under `node16` got TS1479 on every
// re-export (95 from `loopzero-sdk` alone), while `attw` and `publint` stayed green. The only check
// that sees that is the one the consumer runs, so this gate runs it: pack every publishable
// package, install the tarballs into a throwaway project outside the repository, import every
// declared subpath, and compile.
//
// Four consumers share one install:
//   cjs-node16    "type": "commonjs", module node16      `import * as` compiles to require()
//   esm-node16    "type": "module",   module node16      the import condition
//   cjs-bundler   module preserve, moduleResolution bundler, `import x = require()`
//   esm-bundler   module preserve, moduleResolution bundler, `import * as`
// Each must report zero diagnostics, including diagnostics inside `node_modules`.
//
// The optional peer dependencies the declarations name are installed too: a consumer that imports
// `loopzero-sdk-tools/read-pdf` has `unpdf`, and a missing optional peer is a different question
// from the one this gate asks. Install scripts are skipped; types need no native build.
//
// Needs the build output (`pnpm build`) and network access to the npm registry for the
// third-party dependencies. Fails, never skips, when either is missing.
//
// Usage: node tools/check-consumer-types.mjs [--keep]

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { publishablePackages } from "./check-publish-no-workspace.mjs";

const LABEL = "consumer-types";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_SHOWN = 15;

/**
 * The subpaths of one manifest that a consumer can import with types, for one module system.
 *
 * `./package.json` and wildcard subpaths are left out: the first is JSON, the second names no
 * single module.
 *
 * @param {Record<string, any> | undefined} exportsField
 * @param {"import" | "require"} condition
 * @returns {string[]}
 */
function typedSubpaths(exportsField, condition) {
  return Object.entries(exportsField ?? {})
    .filter(([subpath, value]) => {
      if (subpath.endsWith("package.json") || subpath.includes("*")) return false;
      return typeof value?.[condition]?.types === "string";
    })
    .map(([subpath]) => subpath)
    .sort();
}

/** `name` + subpath → the specifier a consumer writes. */
function specifierFor(name, subpath) {
  return subpath === "." ? name : `${name}${subpath.slice(1)}`;
}

/**
 * The source of one consumer file that imports every given specifier.
 *
 * @param {string[]} specifiers
 * @param {"esm" | "require"} style - `import * as` or `import x = require()`
 */
function consumerSource(specifiers, style) {
  const lines = specifiers.map((specifier, index) =>
    style === "require"
      ? `import m${index} = require(${JSON.stringify(specifier)});`
      : `import * as m${index} from ${JSON.stringify(specifier)};`,
  );
  const names = specifiers.map((_, index) => `m${index}`);
  lines.push(`export const loaded: unknown[] = [${names.join(", ")}];`);
  return `${lines.join("\n")}\n`;
}

/** Diagnostic lines out of `tsc` output. */
function diagnostics(output) {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /error TS\d+/.test(line));
}

const CONSUMERS = [
  {
    id: "cjs-node16",
    type: "commonjs",
    module: "node16",
    resolution: "node16",
    condition: "require",
    style: "esm",
  },
  {
    id: "esm-node16",
    type: "module",
    module: "node16",
    resolution: "node16",
    condition: "import",
    style: "esm",
  },
  {
    id: "cjs-bundler",
    type: "commonjs",
    module: "preserve",
    resolution: "bundler",
    condition: "require",
    style: "require",
  },
  {
    id: "esm-bundler",
    type: "module",
    module: "preserve",
    resolution: "bundler",
    condition: "import",
    style: "esm",
  },
];

/** A reason the gate cannot pass; thrown so the work directory is still removed. */
class ConsumerTypesError extends Error {}

function fail(message) {
  throw new ConsumerTypesError(message);
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) fail(`${command} ${args.join(" ")} could not run: ${result.error.message}`);
  return result;
}

/** The workspace TypeScript and `@types/node`, so the consumers compile with what CI pins. */
function toolchain() {
  const requireFromRoot = createRequire(join(ROOT, "package.json"));
  const typescriptDir = dirname(requireFromRoot.resolve("typescript/package.json"));
  const version = (path) => JSON.parse(readFileSync(path, "utf8")).version;
  return {
    tsc: join(typescriptDir, "bin", "tsc"),
    typescriptVersion: version(join(typescriptDir, "package.json")),
    nodeTypesVersion: version(requireFromRoot.resolve("@types/node/package.json")),
  };
}

function loadPackages() {
  const packages = publishablePackages().map((dir) => ({
    dir,
    manifest: JSON.parse(readFileSync(join(dir, "package.json"), "utf8")),
  }));
  if (packages.length === 0) fail("no publishable package found under packages/");
  const unbuilt = packages.flatMap(({ dir, manifest }) =>
    Object.values(manifest.exports ?? {})
      .flatMap((value) => [value?.import?.types, value?.require?.types])
      .filter((path) => typeof path === "string" && !existsSync(join(dir, path)))
      .map((path) => `${manifest.name}: ${path}`),
  );
  if (unbuilt.length > 0) {
    fail(
      `${unbuilt.length} declared types file(s) do not exist; run 'pnpm build' first:\n  ${unbuilt.join("\n  ")}`,
    );
  }
  return packages;
}

/** The optional peer dependencies outside this workspace, as `name@range`. */
// Optional peers whose newest release a sibling peer refuses, so the install fails before a
// declaration is read. `@opentelemetry/sdk-trace-base` 2.x asks for `@opentelemetry/api` below 1.10,
// while api 1.10 is the newest and the 0.30x exporters ask for it. The narrowed ranges are the
// OpenTelemetry line that installs together: api 1.9 with the 0.223 exporters and logs, and resources and metrics 2.x. Drop them
// once a sdk-trace-base that accepts api 1.10 is out.
const PEER_RANGE_NARROWED = {
  "@opentelemetry/api": ">=1.9.0 <1.10.0",
  "@opentelemetry/exporter-metrics-otlp-http": "^0.223.0",
  "@opentelemetry/exporter-prometheus": "^0.223.0",
  "@opentelemetry/exporter-trace-otlp-http": "^0.223.0",
  "@opentelemetry/resources": "^2.0.0",
  "@opentelemetry/sdk-logs": "^0.223.0",
  "@opentelemetry/sdk-metrics": "^2.0.0",
};

function optionalPeerSpecs(manifests) {
  const ours = new Set(manifests.map((manifest) => manifest.name));
  const specs = new Map();
  for (const manifest of manifests) {
    for (const [name, range] of Object.entries(manifest.peerDependencies ?? {})) {
      if (!ours.has(name) && manifest.peerDependenciesMeta?.[name]?.optional) {
        specs.set(name, `${name}@${PEER_RANGE_NARROWED[name] ?? range}`);
      }
    }
  }
  return [...specs.values()].sort();
}

/** Packs every package and installs the tarballs into `<work>/consumer`. */
function installConsumer(work, packages, nodeTypesVersion) {
  const tarballs = join(work, "tarballs");
  mkdirSync(tarballs);
  for (const { dir } of packages) {
    const packed = run("pnpm", ["pack", "--pack-destination", tarballs], dir);
    if (packed.status !== 0) fail(`pnpm pack failed in ${dir}:\n${packed.stdout}${packed.stderr}`);
  }
  const install = join(work, "consumer");
  mkdirSync(install);
  // mem0ai 3 asks for @anthropic-ai/sdk 0.40 as an optional peer and the Claude Agent SDK for 0.93 or
  // later, so npm installs the two together only when told which one wins. Any other conflict fails.
  const overrides = { mem0ai: { "@anthropic-ai/sdk": ">=0.93.0" } };
  writeFileSync(
    join(install, "package.json"),
    JSON.stringify({ name: "consumer", private: true, overrides }),
  );
  const specs = [
    ...readdirSync(tarballs).map((file) => join(tarballs, file)),
    `@types/node@${nodeTypesVersion}`,
    ...optionalPeerSpecs(packages.map(({ manifest }) => manifest)),
  ];
  const installed = run(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", ...specs],
    install,
  );
  if (installed.status !== 0) fail(`npm install failed:\n${installed.stdout}${installed.stderr}`);
  return install;
}

/** Writes and compiles one consumer project; returns its diagnostics and subpath count. */
function checkConsumer(install, consumer, packages, tsc) {
  const dir = join(install, consumer.id);
  mkdirSync(dir);
  const specifiers = packages.flatMap(({ manifest }) =>
    typedSubpaths(manifest.exports, consumer.condition).map((subpath) =>
      specifierFor(manifest.name, subpath),
    ),
  );
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: consumer.type }));
  writeFileSync(join(dir, "consumer.ts"), consumerSource(specifiers, consumer.style));
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "es2022",
        lib: ["es2023"],
        module: consumer.module,
        moduleResolution: consumer.resolution,
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        types: ["node"],
        typeRoots: [join(install, "node_modules", "@types")],
      },
      files: ["consumer.ts"],
    }),
  );
  const result = run(process.execPath, [tsc, "-p", dir], dir);
  const found = diagnostics(`${result.stdout}${result.stderr}`);
  if (result.status !== 0 && found.length === 0) {
    fail(
      `tsc exited ${result.status} with no diagnostic in ${consumer.id}:\n${result.stdout}${result.stderr}`,
    );
  }
  return { found, subpaths: specifiers.length };
}

function report(consumer, { found, subpaths }) {
  const head = `[${LABEL}] ${found.length === 0 ? "ok  " : "FAIL"} ${consumer.id.padEnd(12)} ${subpaths} subpaths, ${found.length} error(s)`;
  if (found.length === 0) {
    console.log(head);
    return;
  }
  console.error(head);
  for (const line of found.slice(0, MAX_SHOWN)) console.error(`      ${line}`);
  if (found.length > MAX_SHOWN) console.error(`      ... ${found.length - MAX_SHOWN} more`);
}

function main() {
  const keep = process.argv.includes("--keep");
  const { tsc, typescriptVersion, nodeTypesVersion } = toolchain();
  const packages = loadPackages();
  const work = mkdtempSync(join(tmpdir(), "loopzero-consumer-types-"));
  try {
    const install = installConsumer(work, packages, nodeTypesVersion);
    let failed = 0;
    for (const consumer of CONSUMERS) {
      const outcome = checkConsumer(install, consumer, packages, tsc);
      report(consumer, outcome);
      if (outcome.found.length > 0) failed += 1;
    }
    if (failed > 0) {
      console.error(
        `\n[${LABEL}] FAIL: ${failed} of ${CONSUMERS.length} consumer project(s) do not typecheck ` +
          `with skipLibCheck off (typescript ${typescriptVersion}).`,
      );
      if (keep) console.error(`  Kept the consumer projects in ${install}`);
      process.exitCode = 1;
      return;
    }
    console.log(
      `[${LABEL}] PASS: ${packages.length} packed package(s) typecheck in ${CONSUMERS.length} ` +
        `consumer projects with skipLibCheck off (typescript ${typescriptVersion}).`,
    );
  } finally {
    if (!keep) rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (error) {
    if (!(error instanceof ConsumerTypesError)) throw error;
    console.error(`[${LABEL}] FAIL: ${error.message}`);
    process.exit(1);
  }
}
