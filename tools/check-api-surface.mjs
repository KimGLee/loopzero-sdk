#!/usr/bin/env node

// The public surface of `loopzero-sdk`, compared with the previous release's.
//
// `check-public-surface`, `check-dts-export-parity` and `check-dts-exports` ask whether the CURRENT
// `.d.ts` is consistent with itself. None asks whether it still matches what consumers installed
// last time, so a PR deleting a stable export passed them all. This gate keeps a committed
// baseline (`tools/api-surface/sdk.json`) and fails when:
//
//   1. the baseline differs from the freshly generated surface (the diff names the names);
//   2. against the baseline on the PR base, a stable name is removed, renamed, demoted to
//      experimental, or its declaration changes other than by an added optional property, and no
//      changeset added in the PR range declares the breaking bump: `"loopzero-sdk": major`, or
//      `minor` while the package is still `0.Y.Z` (the API stability ADR lets the minor stand in
//      for the major there, so a break does not have to publish 1.0.0);
//   3. a stable name is removed less than DEPRECATION_WINDOW_DAYS after `deprecatedSince`, major
//      or not.
//
// THE ORACLE IS THE COMPILER (see `check-public-surface.mjs`): names, tiers and declarations come
// from the TypeScript checker and printer, never from matching `.d.ts` text.
//
// The PR base is GITHUB_BASE_REF / API_SURFACE_BASE, else origin/workspace, else origin/main, and a
// missing remote ref is fetched (CI checks out shallowly). If no base can be established the gate
// FAILS: a skipped comparison would let a deleted stable export through. Only a base that has no
// baseline file yet (the bootstrap PR) is accepted without a comparison.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { declaredEntries, ROOT } from "./lib/published-entries.mjs";

/** ADR `api-stability-policy.md`, "CI gate": proposed, awaiting confirmation. One constant. */
export const DEPRECATION_WINDOW_DAYS = 90;
export const PACKAGE = "loopzero-sdk";
export const BASELINE_PATH = join(ROOT, "tools/api-surface/sdk.json");
const DAY_MS = 86_400_000;

const printer = ts.createPrinter({ removeComments: true });

const entryKey = (e) => `${e.subpath}#${e.condition}`;
const isInternal = (subpath) => subpath === "./internal" || subpath.startsWith("./internal/");

/**
 * A printed declaration without what the declaration FILE layout puts into it.
 *
 * A bundled `.d.ts` prints `declare class X`, writes a type it did not import as
 * `import("./chunk-AbC.js").T`, reaches zod through `zod.ZodType`, and renames a clashing `T` to
 * `T$1`. A file-per-module `.d.ts` prints `export declare class X`, `import("../types/t.js").T` and
 * `import("zod").ZodType`. The checker also orders unions, and the properties of an inferred object
 * type, by the order it met the types in. None of that is the API: the export map says what is
 * exported, and `T` is the same type wherever its file sits. So the text is parsed back, every
 * qualified type name is reduced to its last name, every union and every object type made only of
 * properties is sorted, and the result is printed again. Applied to both sides of a comparison, so
 * a baseline written from either layout compares with the other.
 *
 * The `require` side reads the `.d.cts` twin of each module (#20), so a type query there names
 * `typeof import("../agent.cjs").Agent` where the `import` side names `../agent.js`. That is the
 * same module in the other format, so a relative `.cjs` specifier is read as its `.js` twin.
 */
export function normalizeDeclaration(text) {
  const plain = text
    .replace(/(^|\n)export (declare |type |interface |const |function |abstract )/g, "$1$2")
    .replace(/\b([A-Za-z_]\w*)\$\d+\b/g, "$1")
    .replace(/(\bimport\(\s*(["'])\.{1,2}\/[^"']*?)\.cjs\2/g, "$1.js$2");
  const file = ts.createSourceFile("d.ts", plain, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  if (file.parseDiagnostics?.length) return plain;
  const byText = (x, y) =>
    printer
      .printNode(ts.EmitHint.Unspecified, x, file)
      .localeCompare(printer.printNode(ts.EmitHint.Unspecified, y, file));
  const canonical = (context) => {
    const visit = (node) => canonicalNode(ts.visitEachChild(node, visit, context), byText);
    return visit;
  };
  const result = ts.transform(file, [canonical]);
  const printed = printer.printFile(result.transformed[0]).trimEnd();
  result.dispose();
  return printed;
}

/** A type name written without the module or namespace that qualifies it. */
function unqualified(name) {
  return ts.factory.createIdentifier(ts.isQualifiedName(name) ? name.right.text : name.text);
}

/** One node of a declaration in canonical form; its children are already canonical. */
function canonicalNode(n, byText) {
  if (ts.isImportTypeNode(n) && n.qualifier && !n.isTypeOf) {
    return ts.factory.createTypeReferenceNode(unqualified(n.qualifier), n.typeArguments);
  }
  if (ts.isTypeReferenceNode(n) && ts.isQualifiedName(n.typeName)) {
    return ts.factory.updateTypeReferenceNode(n, unqualified(n.typeName), n.typeArguments);
  }
  if (ts.isUnionTypeNode(n)) {
    return ts.factory.updateUnionTypeNode(n, ts.factory.createNodeArray([...n.types].sort(byText)));
  }
  if (ts.isTypeLiteralNode(n) && n.members.every(ts.isPropertySignature)) {
    return ts.factory.updateTypeLiteralNode(
      n,
      ts.factory.createNodeArray([...n.members].sort(byText)),
    );
  }
  return n;
}

/**
 * The name `identifier` was declared under, when it is a local alias of it (`import type { Skill
 * as SkillShape }`); undefined otherwise.
 */
function declaredName(checker, identifier) {
  const symbol = checker.getSymbolAtLocation(identifier);
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Alias)) return undefined;
  const target = checker.getAliasedSymbol(symbol);
  // An alias the program cannot resolve (`types: []` leaves `node:http` out) lands on the checker's
  // `unknown` symbol, which has no declaration; a namespace import lands on a module, whose name
  // is a file path. Both keep the name they are written with.
  if (!target?.declarations?.length || target.flags & ts.SymbolFlags.Module) return undefined;
  const name = target.getName();
  return name !== identifier.text && !name.startsWith("__") ? name : undefined;
}

/** `node` with an aliased name replaced by its declared name, or undefined when nothing changes. */
function renamedNode(checker, node, visit) {
  const f = ts.factory;
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const name = declaredName(checker, node.typeName);
    return name && f.createTypeReferenceNode(name, visitArgs(node, visit));
  }
  if (ts.isQualifiedName(node) && ts.isIdentifier(node.left)) {
    const name = declaredName(checker, node.left);
    return name && f.createQualifiedName(f.createIdentifier(name), node.right);
  }
  if (ts.isExpressionWithTypeArguments(node) && ts.isIdentifier(node.expression)) {
    const name = declaredName(checker, node.expression);
    return (
      name && f.createExpressionWithTypeArguments(f.createIdentifier(name), visitArgs(node, visit))
    );
  }
  return undefined;
}

function visitArgs(node, visit) {
  return node.typeArguments && ts.visitNodes(node.typeArguments, visit);
}

/**
 * Prints a declaration with every aliased name written as the name it was declared under:
 * `import type { Skill as SkillShape }` makes a file-per-module `.d.ts` say `SkillShape` where the
 * bundle said `Skill`, and the checker knows both are `Skill`.
 */
function printCanonicalNames(checker, decl) {
  const sourceFile = decl.getSourceFile();
  const rename = (context) => {
    const visit = (node) =>
      renamedNode(checker, node, visit) ?? ts.visitEachChild(node, visit, context);
    return visit;
  };
  const result = ts.transform(decl, [rename]);
  const printed = printer.printNode(ts.EmitHint.Unspecified, result.transformed[0], sourceFile);
  result.dispose();
  return printed;
}

function declarationText(checker, symbol) {
  const texts = (symbol.declarations ?? []).map((d) =>
    normalizeDeclaration(printCanonicalNames(checker, d)),
  );
  return texts.join("\n");
}

/** `surface` with every declaration normalized; for a baseline written before normalization. */
function normalizedSurface(surface) {
  const entries = {};
  for (const [key, names] of Object.entries(surface.entries)) {
    entries[key] = {};
    for (const [name, record] of Object.entries(names)) {
      entries[key][name] = { ...record, declaration: normalizeDeclaration(record.declaration) };
    }
  }
  return { ...surface, entries };
}

function surfaceOfEntry(entry) {
  const program = ts.createProgram([entry.typesAbs], {
    noEmit: true,
    skipLibCheck: true,
    types: [],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry.typesAbs);
  const moduleSymbol = source && checker.getSymbolAtLocation(source);
  const names = {};
  for (const exported of moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : []) {
    const target =
      exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const tags = target.getJsDocTags(checker).map((t) => t.name);
    names[exported.getName()] = {
      tier: tags.includes("experimental") ? "experimental" : "stable",
      declaration: declarationText(checker, target),
      ...(tags.includes("deprecated") ? { deprecated: true } : {}),
    };
  }
  return names;
}

/**
 * The surface of the given entries (`{subpath, condition, typesAbs}`), `./internal/*` skipped.
 * `previous` is the committed baseline: `deprecatedSince` is the date a name was first seen
 * `@deprecated`, so an existing date is carried and only a new deprecation gets `today`.
 */
export function buildSurface(
  entries,
  { previous, today = new Date().toISOString().slice(0, 10) } = {},
) {
  const out = {};
  const sorted = entries
    .filter((e) => !isInternal(e.subpath))
    .sort((a, b) => entryKey(a).localeCompare(entryKey(b)));
  for (const entry of sorted) {
    const names = surfaceOfEntry(entry);
    const sortedNames = {};
    for (const name of Object.keys(names).sort()) {
      const { deprecated, ...rest } = names[name];
      const since = previous?.entries?.[entryKey(entry)]?.[name]?.deprecatedSince;
      sortedNames[name] = { ...rest, ...(deprecated ? { deprecatedSince: since ?? today } : {}) };
    }
    out[entryKey(entry)] = sortedNames;
  }
  return { package: PACKAGE, entries: out };
}

function membersOf(text) {
  const file = ts.createSourceFile("x.d.ts", text, ts.ScriptTarget.Latest, true);
  const [node, ...rest] = file.statements;
  if (rest.length > 0 || !node) return undefined;
  const body = ts.isInterfaceDeclaration(node)
    ? node
    : ts.isTypeAliasDeclaration(node) && ts.isTypeLiteralNode(node.type)
      ? node.type
      : undefined;
  if (!body) return undefined;
  return {
    header: text.slice(0, body.members.pos),
    members: body.members.map((m) => ({
      text: m.getText(file),
      optional: ts.isPropertySignature(m) && !!m.questionToken,
    })),
  };
}

const OPTIONAL_PROPERTY_LINE = /^\s*(?:readonly\s+)?[\w$]+\?:[^{}]*;$/;

/**
 * True when removing whole single-line optional properties from `next` gives `prev`: the same rule
 * as below for members nested in an object type, a parameter or a class constructor.
 */
function onlyAddsOptionalPropertyLines(prev, next) {
  const want = prev.split("\n");
  let i = 0;
  for (const line of next.split("\n")) {
    if (line === want[i]) {
      i += 1;
    } else if (!OPTIONAL_PROPERTY_LINE.test(line)) {
      return false;
    }
  }
  return i === want.length;
}

/** True when `next` is `prev` plus new optional properties and nothing else. */
export function onlyAddsOptionalProperties(prev, next) {
  if (prev === next) return true;
  if (onlyAddsOptionalPropertyLines(prev, next)) return true;
  const a = membersOf(prev);
  const b = membersOf(next);
  if (!a || !b || a.header !== b.header) return false;
  const nextTexts = new Set(b.members.map((m) => m.text));
  const prevTexts = new Set(a.members.map((m) => m.text));
  return (
    a.members.every((m) => nextTexts.has(m.text)) &&
    b.members.every((m) => prevTexts.has(m.text) || m.optional)
  );
}

function breakingReason(prev, next) {
  if (!next) return "removed";
  if (prev.tier === "stable" && next.tier === "experimental") return "demoted to experimental";
  if (!onlyAddsOptionalProperties(prev.declaration, next.declaration)) return "declaration changed";
  return undefined;
}

/**
 * Breaking changes from `base` to `current`, as `{ where, name, reason, removed }`. Only names that
 * were stable in `base` count; a whole removed entry removes each of its names.
 */
export function breakingChanges(base, current) {
  const out = [];
  for (const [key, names] of Object.entries(base.entries)) {
    for (const [name, prev] of Object.entries(names)) {
      if (prev.tier !== "stable") continue;
      const reason = breakingReason(prev, current.entries[key]?.[name]);
      if (reason) out.push({ where: key, name, reason, removed: reason === "removed", prev });
    }
  }
  return out;
}

/** Removals inside the deprecation window, as strings. A removal with no `deprecatedSince` is not one. */
export function windowViolations(breaking, today) {
  const out = [];
  for (const b of breaking.filter((x) => x.removed && x.prev.deprecatedSince)) {
    const age = Math.floor((Date.parse(today) - Date.parse(b.prev.deprecatedSince)) / DAY_MS);
    if (age < DEPRECATION_WINDOW_DAYS) {
      out.push(
        `${b.where} ${b.name}: removed ${age} days after deprecation (minimum ${DEPRECATION_WINDOW_DAYS})`,
      );
    }
  }
  return out;
}

/** The names that differ between two surfaces, as `entry name` strings. */
export function differingNames(a, b) {
  const out = [];
  for (const key of new Set([...Object.keys(a.entries), ...Object.keys(b.entries)])) {
    const left = a.entries[key] ?? {};
    const right = b.entries[key] ?? {};
    for (const name of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (JSON.stringify(left[name]) !== JSON.stringify(right[name])) out.push(`${key} ${name}`);
    }
  }
  return out.sort();
}

/** The bump a changeset's frontmatter declares for `loopzero-sdk`, or undefined. */
function declaredBump(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return undefined;
  for (const line of match[1].split(/\r?\n/)) {
    const m = /^\s*["']?([^"':]+)["']?\s*:\s*["']?(\w+)["']?\s*$/.exec(line);
    if (m?.[1] === PACKAGE) return m[2];
  }
  return undefined;
}

/** True when some changeset text declares `"loopzero-sdk": major` in its frontmatter. */
export function declaresMajor(text) {
  return declaredBump(text) === "major";
}

/**
 * True when the changeset declares a bump that may break `version`: `major`, or `minor` while the
 * package is `0.Y.Z` ("Packages still at 0.Y.Z follow the same rule with the minor standing in for
 * the major", docs/adr/api-stability-policy.md). An unknown version accepts only `major`.
 */
export function declaresBreakingBump(text, version) {
  const bump = declaredBump(text);
  if (bump === "major") return true;
  return bump === "minor" && typeof version === "string" && version.startsWith("0.");
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function tryGit(root, args) {
  try {
    return git(root, args).trim();
  } catch {
    return undefined;
  }
}

function namedBase(env) {
  const named = env.API_SURFACE_BASE || env.GITHUB_BASE_REF;
  return named ? named.replace(/^origin\//, "") : undefined;
}

function gitError(err) {
  return String(err?.stderr || err?.message || err).trim();
}

/** Fetch `branch` when its remote ref is missing; returns the git error text, if any. */
function ensureRef(root, branch, ref) {
  if (tryGit(root, ["rev-parse", "--verify", "-q", ref])) return undefined;
  try {
    execFileSync(
      "git",
      ["fetch", "--no-tags", "--depth=1", "origin", `+refs/heads/${branch}:${ref}`],
      {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  } catch (err) {
    return gitError(err);
  }
  return undefined;
}

/**
 * The commit to compare against: the merge base with the PR base branch, else that branch's tip
 * (a shallow checkout has no merge base). A missing remote ref is fetched, so no workflow change
 * is needed. When API_SURFACE_BASE or GITHUB_BASE_REF names a branch, only that branch is used and a
 * failure to resolve it is an error; otherwise workspace, then main. `error` means the base cannot
 * be established, which the caller treats as a failure.
 */
function resolveBase(root, env) {
  const named = namedBase(env);
  const candidates = named ? [named] : ["workspace", "main"];
  for (const branch of candidates) {
    const ref = `refs/remotes/origin/${branch}`;
    ensureRef(root, branch, ref);
    const tip = tryGit(root, ["rev-parse", "--verify", "-q", ref]);
    if (tip) return { branch, commit: tryGit(root, ["merge-base", "HEAD", ref]) ?? tip };
  }
  if (named) {
    return {
      error:
        "cannot resolve the PR base branch named by API_SURFACE_BASE or GITHUB_BASE_REF (is it fetched from origin?)",
    };
  }
  return {
    error: "cannot resolve the PR base branch (set API_SURFACE_BASE, or fetch origin/workspace)",
  };
}

function addedChangesets(root, base) {
  const files = git(root, [
    "diff",
    "--name-only",
    "--diff-filter=A",
    base,
    "HEAD",
    "--",
    ".changeset",
  ])
    .split("\n")
    .filter((f) => /^\.changeset\/[^/]+\.md$/.test(f) && !f.endsWith("README.md"));
  return files.map((f) => git(root, ["show", `HEAD:${f}`]));
}

function baseBaseline(root, base, rel) {
  const text = tryGit(root, ["show", `${base}:${rel}`]);
  return text === undefined ? undefined : JSON.parse(text);
}

/**
 * The gate decision, pure: problems for the move from `before` to `current`, given the texts of the
 * changesets added in the PR range.
 */
export function evaluateChange({ before, current, changesets, today, packageVersion }) {
  const breaking = breakingChanges(before, current);
  const problems = windowViolations(breaking, today);
  if (breaking.length > 0 && !changesets.some((c) => declaresBreakingBump(c, packageVersion))) {
    problems.push(
      ...breaking.map(
        (b) =>
          `${b.where} ${b.name}: ${b.reason}, no added changeset declares "${PACKAGE}": major` +
          (packageVersion?.startsWith("0.") ? " (or minor, while it is 0.Y.Z)" : ""),
      ),
    );
  }
  return problems;
}

function compareToBase(current, today, log, ctx) {
  const resolved = resolveBase(ctx.root, ctx.env);
  if (resolved.error) return [resolved.error];
  const base = resolved.commit;
  log(`api-surface: comparing against the resolved PR base commit ${base}`);
  const before = baseBaseline(ctx.root, base, ctx.rel);
  if (!before) {
    log(`base ${base.slice(0, 8)} has no ${ctx.rel}: first baseline, nothing to compare`);
    return [];
  }
  return evaluateChange({
    before: normalizedSurface(before),
    current,
    changesets: addedChangesets(ctx.root, base),
    today,
    packageVersion: ctx.packageVersion,
  });
}

const sdkEntries = () => declaredEntries().filter((e) => e.pkg === PACKAGE);

/** The version in `packages/sdk/package.json`, or undefined when there is none (a test fixture). */
function sdkVersion(root) {
  try {
    return JSON.parse(readFileSync(join(root, "packages/sdk/package.json"), "utf8")).version;
  } catch (err) {
    if (err?.code === "ENOENT") return undefined;
    throw err;
  }
}

function settings(opts) {
  const root = opts.root ?? ROOT;
  const baselinePath = opts.baselinePath ?? BASELINE_PATH;
  return {
    today: opts.today ?? new Date().toISOString().slice(0, 10),
    log: opts.log ?? console.error,
    baselinePath,
    entries: opts.entries ?? sdkEntries,
    ctx: {
      root,
      env: opts.env ?? process.env,
      rel: relative(root, baselinePath),
      packageVersion: "packageVersion" in opts ? opts.packageVersion : sdkVersion(root),
    },
  };
}

function checkProblems(previous, current, cfg) {
  if (!previous) return ["no committed baseline: run node tools/check-api-surface.mjs --write"];
  const drift = differingNames(previous, current).map((n) => `baseline differs: ${n}`);
  return [...drift, ...compareToBase(current, cfg.today, cfg.log, cfg.ctx)];
}

function readBaseline(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return undefined;
    throw err;
  }
  return JSON.parse(text);
}

export function main(argv, opts = {}) {
  const cfg = settings(opts);
  const previous = readBaseline(cfg.baselinePath);
  const current = buildSurface(cfg.entries(), { previous, today: cfg.today });
  if (argv.includes("--write")) {
    writeFileSync(cfg.baselinePath, `${JSON.stringify(current, null, 2)}\n`);
    cfg.log(`wrote ${cfg.baselinePath}`);
    return 0;
  }
  const problems = checkProblems(previous, current, cfg);
  for (const p of problems) cfg.log(`FAIL ${p}`);
  cfg.log(
    problems.length > 0
      ? "api-surface: FAIL (regenerate with --write; breaking changes need a major changeset, or a minor one while the package is 0.Y.Z)"
      : "api-surface: PASS",
  );
  return problems.length > 0 ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  process.exit(main(process.argv.slice(2)));
