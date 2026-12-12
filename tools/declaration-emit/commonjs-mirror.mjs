// Writes the CommonJS half of a package's declarations: a `.d.cts` for every `.d.ts` that a
// `require.types` entry reaches, with each relative `.js` specifier rewritten to `.cjs`.
//
// WHY THE WHOLE REACHABLE TREE, AND WHY THE SPECIFIERS CHANGE. TypeScript decides the module
// format of a declaration file by its extension and, for `.d.ts`, by the nearest `package.json`
// `type`. Every package here is `"type": "module"`, so each `.d.ts` is an ES module to the
// compiler. A `.d.cts` entry that says `export * from "./agent.js"` therefore makes a CommonJS file
// import an ES module, and a CommonJS consumer that checks library types (`skipLibCheck: false`,
// `module: node16`) gets TS1479 on every such line (#20). Until 0.5.0 only the bundled entries
// were byte-copied to `.d.cts` and still imported a few per-module `.d.ts` files (6 TS1479 and
// 3 TS1541 on `workflow.d.cts` in 0.4.5); from 0.5.0 every entry is file-per-module and the root
// entry alone produced 95. The fix is to give the CommonJS side its own copy of every module it
// reaches, naming `./agent.cjs` so the compiler resolves `./agent.d.cts`, a CommonJS file.
//
// BARE SPECIFIERS. A bare import (`zod`, `loopzero-sdk/errors`) goes through that package's own
// `exports`, whose `require` condition picks its CommonJS types, so it is left alone. The exception
// is a package that publishes ES module types only (`@agentclientprotocol/sdk` 0.22): no CommonJS
// file may import it, so the `.d.cts` imports it as a type with `resolution-mode: "import"`, which
// TypeScript 5.3 and later read. A declaration file holds no values, so this changes no meaning.
// A form that cannot be made type-only (`export ... from` such a package) fails the build.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/**
 * A relative module specifier in a declaration file: `from "./x.js"`, `import("./x.js")`,
 * `import "./x.js"` and `require("./x.js")`. Group 3 is the specifier.
 */
const RELATIVE_SPECIFIER =
  /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])(\.\.?\/[^"'\n]*)\2/g;

/** An `import ... from "bare"` statement. Groups: 1 `type ` or empty, 2 clause, 3 quote, 4 specifier. */
const BARE_IMPORT_STATEMENT =
  /\bimport\s+(type\s+)?([^;"']*?)\s+from\s*(["'])([^."'][^"']*)\3\s*;/g;

/** An `export ... from "bare"` statement. Group 2 is the specifier. */
const BARE_EXPORT_FROM = /\bexport\s+[^;"']*?\bfrom\s*(["'])([^."'][^"']*)\1/g;

/** An `import("bare")` type. Groups: 1 quote, 2 specifier. */
const BARE_IMPORT_TYPE = /\bimport\s*\(\s*(["'])([^."'][^"']*)\1\s*\)/g;

const IMPORT_MODE = '{ "resolution-mode": "import" }';

/** `import x` and `import { a, type b }` become `import type x` and `import type { a, b }`. */
function typeOnlyClause(clause) {
  return clause.replace(/([{,]\s*)type\s+/g, "$1");
}

function rewriteRelative(text, found) {
  return text.replace(RELATIVE_SPECIFIER, (match, lead, quote, specifier) => {
    if (!specifier.endsWith(".js")) {
      found.unsupported.push(`relative specifier "${specifier}" does not end in .js`);
      return match;
    }
    found.specifiers.push(specifier);
    return `${lead}${quote}${specifier.slice(0, -".js".length)}.cjs${quote}`;
  });
}

function rewriteEsmOnly(text, isEsmOnly, found) {
  for (const [, , specifier] of text.matchAll(BARE_EXPORT_FROM)) {
    if (isEsmOnly(specifier)) {
      found.unsupported.push(
        `"${specifier}" publishes ES module types only and is re-exported, which a .d.cts cannot do`,
      );
    }
  }
  return text
    .replace(BARE_IMPORT_STATEMENT, (match, _type, clause, quote, specifier) => {
      if (!isEsmOnly(specifier)) return match;
      return `import type ${typeOnlyClause(clause)} from ${quote}${specifier}${quote} with ${IMPORT_MODE};`;
    })
    .replace(BARE_IMPORT_TYPE, (match, quote, specifier) => {
      if (!isEsmOnly(specifier)) return match;
      return `import(${quote}${specifier}${quote}, { with: ${IMPORT_MODE} })`;
    });
}

/**
 * Rewrites one declaration file for its `.d.cts` twin.
 *
 * Pure, so the rewrite is testable without a build. A relative specifier that does not end in
 * `.js` is reported in `unsupported` and left as it was: an extensionless or `.mjs` specifier has
 * no CommonJS twin to point at, and guessing one would publish a file that resolves to nothing.
 *
 * @param {string} text - the `.d.ts` source
 * @param {(specifier: string) => boolean} [isEsmOnly] - whether a bare specifier names a package
 *   that publishes ES module types only
 * @returns {{ text: string, specifiers: string[], unsupported: string[] }}
 */
export function toCommonJsDeclaration(text, isEsmOnly = () => false) {
  const found = { specifiers: [], unsupported: [] };
  const rewritten = rewriteEsmOnly(rewriteRelative(text, found), isEsmOnly, found);
  return { text: rewritten, ...found };
}

/** `@scope/name/sub` → `@scope/name`, `name/sub` → `name`. */
function packageNameOf(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * Whether a manifest publishes ES module types only: `"type": "module"` and no `require`
 * condition anywhere in its `exports`. Pure.
 *
 * @param {Record<string, any>} manifest
 */
export function publishesEsmTypesOnly(manifest) {
  if (manifest.type !== "module") return false;
  return !JSON.stringify(manifest.exports ?? {}).includes('"require"');
}

/** The manifest of an installed package, looked up the way Node walks `node_modules`. */
function installedManifest(fromDir, name) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name, "package.json");
    if (existsSync(candidate)) return JSON.parse(readFileSync(candidate, "utf8"));
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * `isEsmOnly` for declarations of the package at `packageDir`, memoised per package name. A bare
 * specifier whose package is not installed is not ES-module-only: tsc already resolved every
 * import while emitting, so an absent package is a builtin such as `node:fs`.
 */
function esmOnlyResolver(packageDir) {
  const cache = new Map();
  return (specifier) => {
    const name = packageNameOf(specifier);
    if (!cache.has(name)) {
      const manifest = installedManifest(packageDir, name);
      cache.set(name, manifest !== undefined && publishesEsmTypesOnly(manifest));
    }
    return cache.get(name);
  };
}

function entryProblem(packageDir, { subpath, esm, cjs }) {
  if (cjs !== esm.replace(/\.d\.ts$/, ".d.cts")) {
    return (
      `${subpath}: require.types ${relative(packageDir, cjs)} is not the .d.cts twin of ` +
      `import.types ${relative(packageDir, esm)}; name them alike so relative imports between ` +
      "entries resolve on both sides"
    );
  }
  if (!existsSync(esm)) {
    return `${subpath}: ${relative(packageDir, esm)} was not emitted, so ${relative(packageDir, cjs)} cannot be written`;
  }
  return undefined;
}

/** Writes the `.d.cts` of one `.d.ts` and returns the `.d.ts` files it imports. */
function mirrorOne(packageDir, file, isEsmOnly, problems) {
  const where = relative(packageDir, file);
  const { text, specifiers, unsupported } = toCommonJsDeclaration(
    readFileSync(file, "utf8"),
    isEsmOnly,
  );
  for (const reason of unsupported) problems.push(`${where}: ${reason}`);
  const next = [];
  for (const specifier of specifiers) {
    const target = resolve(dirname(file), specifier.replace(/\.js$/, ".d.ts"));
    if (existsSync(target)) next.push(target);
    else problems.push(`${where}: "${specifier}" resolves to no ${relative(packageDir, target)}`);
  }
  const twin = file.replace(/\.d\.ts$/, ".d.cts");
  mkdirSync(dirname(twin), { recursive: true });
  writeFileSync(twin, text);
  return next;
}

/**
 * Mirrors every declaration reachable from `entries` into `.d.cts`.
 *
 * @param {object} args
 * @param {string} args.packageDir - the package root, for readable error paths and lookups
 * @param {{ subpath: string, esm: string, cjs: string }[]} args.entries - absolute `.d.ts` and
 *   `.d.cts` paths of each `exports` subpath that declares both conditions
 * @returns {{ written: number, problems: string[] }}
 */
export function mirrorCommonJsDeclarations({ packageDir, entries }) {
  const problems = [];
  const queue = [];
  for (const entry of entries) {
    const problem = entryProblem(packageDir, entry);
    if (problem === undefined) queue.push(entry.esm);
    else problems.push(problem);
  }
  const isEsmOnly = esmOnlyResolver(packageDir);
  const seen = new Set();
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...mirrorOne(packageDir, file, isEsmOnly, problems));
  }
  return { written: seen.size, problems };
}

/**
 * The `exports` subpaths of a manifest that declare both an `import.types` and a distinct
 * `require.types`, as absolute paths under `packageDir`.
 *
 * @param {string} packageDir
 * @param {Record<string, any> | undefined} exportsField
 */
export function commonJsTypedEntries(packageDir, exportsField) {
  const entries = [];
  for (const [subpath, conditions] of Object.entries(exportsField ?? {})) {
    const esm = conditions?.import?.types;
    const cjs = conditions?.require?.types;
    if (typeof esm !== "string" || typeof cjs !== "string" || esm === cjs) continue;
    entries.push({ subpath, esm: join(packageDir, esm), cjs: join(packageDir, cjs) });
  }
  return entries;
}
