import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";

import { estimateTokens } from "../../../compaction.js";
import { ConfigurationError } from "../../../errors.js";
import type {
  ContextBudget,
  ContextSettings,
  ContextSnapshot,
  ContextSource,
  SDKContextManager,
} from "../../../types/context.js";
import { loadMarkdownEntities } from "../../persistence/markdown-config-loader.js";
import { loopzeroConfigRoot } from "../../persistence/paths.js";
import { insideRoot } from "../../security/path-containment.js";
import { type CompatSourceDeclaration, kindsForSurface } from "../compat/foreign-config-sources.js";
import { warnOnce } from "../hooks/hooks-source.js";
import {
  type AggregatorSource,
  applyAggregateCap,
  DEFAULT_MAX_BYTES_TOTAL,
} from "./context-aggregator.js";
import { runDiscovery } from "./context-discovery-runner.js";
import { ContextSourceFrontmatterSchema } from "./context-frontmatter.js";
import { DEFAULT_MAX_BYTES_PER_FILE, loadPlainMarkdown } from "./context-loaders.js";

/**
 * File-based context manager. Reads `.loopzero/context.json` from the
 * workspace cwd when `local.settingSources` includes `"project"`, loads each
 * referenced source, applies excludes, and exposes a redacted public
 * snapshot via `snapshot()`. Re-reads via `refresh()`.
 *
 * Public output is secret-free by design — raw absolute paths, .env content,
 * and excluded-file content never appear.
 *
 * @internal
 */

interface FileContextConfig {
  sources: Array<{ name: string; path: string }>;
  exclude?: string[];
  maxTokens?: number;
}

interface InternalState {
  config: FileContextConfig;
  loadedSources: Array<{
    name: string;
    path: string;
    status: ContextSource["status"];
    content: string;
  }>;
}

export class FileContextManager implements SDKContextManager {
  private state: InternalState | undefined;
  /**
   * The in-scope file set used by the most recent `refresh`. Tracked so
   * `applyScope` only touches state when the scope actually changes — a
   * caller that never scopes (the common case) keeps the create-time
   * snapshot untouched, at zero per-send cost.
   */
  private lastScope: ReadonlyArray<string> = [];

  /**
   * @param compatSources - What the consumer declared in `local.compatSources` (or
   * `.loopzero/config.json`), as `resolveCompatSources` resolved it. `undefined` means the caller
   * did not thread the declaration through at all and every dialect runs — the pre-#652 behaviour,
   * kept so an internal caller constructing this directly does not silently lose content. An empty
   * ARRAY is different and is the fix: it means the consumer declared no foreign dialect, so
   * `.claude/rules/*.md` does not reach the prompt.
   */
  constructor(
    private readonly cwd: string,
    private readonly settings: ContextSettings,
    private readonly settingSourcesIncludeProject: boolean,
    private readonly compatSources?: readonly CompatSourceDeclaration[],
  ) {}

  /**
   * The dialect kinds granted the `context` surface, or `undefined` when nothing was declared to
   * this instance.
   *
   * Routed through `kindsForSurface` rather than reading `.kind` off the declarations, so the
   * fail-closed rules #524 established govern this surface like the other four: a bare string admits
   * everything, an object with no `import` admits nothing, and an unrecognised surface name narrows
   * rather than widens. An unknown kind matches no spec, so it admits nothing either.
   */
  private grantedContextDialects(): ReadonlyArray<string> | undefined {
    if (this.compatSources === undefined) return undefined;
    return kindsForSurface(this.compatSources, "context");
  }

  async initialize(): Promise<void> {
    await this.refresh();
  }

  /**
   * `context.manager: "file"` is itself an opt-in for project-level context loading, even when
   * `local.settingSources` does not include "project".
   */
  private loadsProjectContext(): boolean {
    return this.settingSourcesIncludeProject || this.settings.manager === "file";
  }

  /**
   * Re-run discovery for a specific per-send in-scope file set (T3). Path-scoped
   * rules (`.loopzero/rules/*.md`, `.cursor/rules/*.mdc` globs) activate iff a
   * pattern matches one of `contextPaths`. Idempotent: unchanged scope is a
   * no-op, and `undefined` scope while never previously scoped never touches
   * state (preserves the create-time snapshot for non-users).
   */
  async applyScope(contextPaths: ReadonlyArray<string> | undefined): Promise<void> {
    const scope = contextPaths ?? [];
    if (scope.length === 0 && this.lastScope.length === 0) return;
    if (sameScope(scope, this.lastScope)) return;
    await this.refresh({ touchedFiles: scope });
  }

  async refresh(opts?: { touchedFiles?: ReadonlyArray<string> }): Promise<void> {
    // Asked on every read, not only the first: `Agent.reload` and a send with `contextPaths` come
    // through here too, and must not bring in files the app never opted into.
    if (!this.loadsProjectContext()) {
      this.state = { config: { sources: [] }, loadedSources: [] };
      return;
    }
    const touchedFiles = opts?.touchedFiles ?? [];
    // Defensive copy — never alias the caller's array, so a caller reusing +
    // mutating the same `contextPaths` array between sends cannot corrupt the
    // `sameScope` short-circuit in `applyScope`.
    this.lastScope = [...touchedFiles];
    const config = await loadContextConfig(this.cwd);

    // Phase 5 (ADRs D150-D156): multi-format discovery for AGENTS.md,
    // CLAUDE.md, GEMINI.md, .cursor/rules/*.mdc, .loopzero/LOOPZERO.md.
    // Existing `.loopzero/context/*.md` legacy sources keep working via
    // the path above; we feed them into the aggregator alongside the
    // newly-discovered sources.
    const maxBytesPerFile = this.settings.maxBytesPerFile ?? DEFAULT_MAX_BYTES_PER_FILE;
    const legacy = await loadSources(config, this.cwd, maxBytesPerFile);
    const maxBytesTotal = this.settings.maxBytesTotal ?? DEFAULT_MAX_BYTES_TOTAL;
    const granted = this.grantedContextDialects();
    const discovered = await runDiscovery({
      cwd: this.cwd,
      maxBytesPerFile,
      skipLegacyLoopZeroContext: true,
      touchedFiles,
      // #652 — the grant this path never consulted. Without it, a consumer who enabled project
      // scope for its OWN `.loopzero/` also received a cloned repository's `.claude/rules/*.md`,
      // through a door the hooks/skills/subagents/plugins gate does not cover.
      ...(granted === undefined ? {} : { declaredCompatKinds: granted }),
    });

    // An excluded source must NOT be resurrected here. `loadSources` marks a source `excluded` when
    // it resolves outside the project root (or matches `exclude`), and this mapping used to carry
    // EVERY legacy source into the aggregator — after which `loadedSources` below stamps
    // `"included"` on everything the budget kept. The containment verdict was computed and then
    // discarded three statements later, so `snapshot()` reported an excluded source as included.
    // The content was empty, so nothing leaked through this path; the STATUS was a lie, and a
    // consumer auditing "what is in my context" got the wrong answer.
    const legacyAsAggregator: AggregatorSource[] = legacy
      .filter((src) => src.status !== "excluded")
      .map((src) => ({
        id: src.name,
        source: src.path,
        content: src.content,
        priority: 50, // matches DEFAULT_DISCOVERY_SPECS loopzero-context
        truncated: src.status === "summarized",
      }));

    const { kept } = applyAggregateCap([...discovered, ...legacyAsAggregator], maxBytesTotal);

    // Materialize kept sources as InternalState entries. Public type
    // `ContextSourceStatus` uses `"summarized"` for "trimmed to fit budget".
    const loadedSources: InternalState["loadedSources"] = kept.map((s) => ({
      name: s.id,
      path: s.source,
      status: s.truncated ? "summarized" : "included",
      content: s.content,
    }));

    this.state = { config, loadedSources };
  }

  snapshot(): Promise<ContextSnapshot> {
    const state = this.state ?? { config: { sources: [] }, loadedSources: [] };
    const sources: ContextSource[] = state.loadedSources.map((src) => ({
      name: src.name,
      ...relativeSourcePath(this.cwd, src.path),
      status: src.status,
    }));
    const budget: ContextBudget = {};
    const maxTokens = this.settings.maxTokens ?? state.config.maxTokens;
    if (maxTokens !== undefined) budget.maxTokens = maxTokens;
    budget.usedTokens = state.loadedSources.reduce(
      (total, src) => total + estimateTokens(src.content),
      0,
    );
    return Promise.resolve({ runtime: "local", sources, budget });
  }

  /**
   * Internal-only — returns the text of each source so the system-prompt
   * `ContextPromptProvider` can format the `<source>` body. The public
   * `snapshot()` carries no source text, only an estimated token count.
   *
   * @internal
   */
  internalAssemblySnapshot(): {
    sources: Array<{ name: string; status: ContextSource["status"]; content: string }>;
    maxTokens: number | undefined;
  } {
    const state = this.state ?? { config: { sources: [] }, loadedSources: [] };
    const maxTokens = this.settings.maxTokens ?? state.config.maxTokens;
    return {
      sources: state.loadedSources.map((src) => ({
        name: src.name,
        status: src.status,
        content: src.content,
      })),
      maxTokens,
    };
  }
}

/**
 * Load context config with MD-first fallback (ADR D77, T2.2).
 *
 *   1. `.loopzero/context/<name>.md` (preferred).
 *   2. `.loopzero/context.json` (deprecated; emits warn).
 *   3. Neither → empty sources.
 *
 * @internal
 */
async function loadContextConfig(cwd: string): Promise<FileContextConfig> {
  const mdDir = join(loopzeroConfigRoot(cwd), "context");
  const jsonPath = join(loopzeroConfigRoot(cwd), "context.json");

  const mdEntities = await loadMarkdownEntities({
    dir: mdDir,
    schema: ContextSourceFrontmatterSchema,
    pattern: "flat",
    errorCodePrefix: "context",
  });

  if (mdEntities.length > 0) {
    if (existsSync(jsonPath)) {
      warnOnce(
        "context-both-present",
        "[loopzero-sdk] both .loopzero/context/ and .loopzero/context.json detected — using markdown; remove context.json",
      );
    }
    return {
      sources: mdEntities
        .filter((e) => e.frontmatter.enabled !== false)
        .map((e) => ({ name: e.frontmatter.name ?? e.slug, path: e.frontmatter.path })),
    };
  }

  // Fallback: JSON
  if (!existsSync(jsonPath)) return { sources: [] };

  warnOnce(
    "context-json-deprecated",
    // Names no command: `loopzero-migrate-config` was unpublished with the `bin` entry, and a warning
    // that tells you to run something the package does not ship is worse than one that tells you
    // what the target looks like.
    "[loopzero-sdk] .loopzero/context.json is deprecated; move each entry to its own file under .loopzero/context/<name>.md",
  );

  let raw: string;
  try {
    raw = await readFile(jsonPath, "utf8");
  } catch (cause) {
    throw new ConfigurationError(`Failed to read context config: ${jsonPath}`, {
      code: "context_read_error",
      cause,
    });
  }
  return parseConfig(raw, jsonPath);
}

function parseConfig(raw: string, configPath: string): FileContextConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new ConfigurationError(`Invalid JSON in context config: ${configPath}`, {
      code: "context_json_invalid",
      cause,
    });
  }
  if (!parsed || typeof parsed !== "object") {
    throw new ConfigurationError(`Context config must be an object: ${configPath}`, {
      code: "context_config_shape",
    });
  }
  const record = parsed as Record<string, unknown>;
  const sources = readSources(record.sources, configPath);
  const exclude = Array.isArray(record.exclude)
    ? record.exclude.filter((entry): entry is string => typeof entry === "string")
    : undefined;
  const maxTokens = typeof record.maxTokens === "number" ? record.maxTokens : undefined;
  const result: FileContextConfig = { sources };
  if (exclude !== undefined) result.exclude = exclude;
  if (maxTokens !== undefined) result.maxTokens = maxTokens;
  return result;
}

function readSources(
  sourcesRaw: unknown,
  configPath: string,
): Array<{ name: string; path: string }> {
  if (!Array.isArray(sourcesRaw)) {
    throw new ConfigurationError(`Context config sources must be an array: ${configPath}`, {
      code: "context_sources_shape",
    });
  }
  return sourcesRaw
    .filter(
      (entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object",
    )
    .map((entry) => {
      const name = typeof entry.name === "string" ? entry.name : "";
      const path = typeof entry.path === "string" ? entry.path : "";
      return { name, path };
    })
    .filter((entry) => entry.name.length > 0 && entry.path.length > 0);
}

async function loadSources(
  config: FileContextConfig,
  cwd: string,
  maxBytesPerFile: number,
): Promise<InternalState["loadedSources"]> {
  const results: InternalState["loadedSources"] = [];
  for (const source of config.sources) {
    if (isExcluded(source.path, config.exclude)) {
      results.push({ ...source, status: "excluded", content: "" });
      continue;
    }
    const absolute = resolvePath(cwd, source.path);
    // The path comes from `.loopzero/context/*.md` frontmatter — repository-controlled, so untrusted.
    // This was `absolute.startsWith(resolvePath(cwd))`, which admitted a sibling directory whose
    // name extends the project's (`<cwd>-evil`) and any symlink resolving outside the root.
    if (!insideRoot(absolute, cwd)) {
      results.push({ ...source, status: "excluded", content: "" });
      continue;
    }
    // One read, with no separate check that the file exists: between the two the path could come to
    // resolve to another file (CodeQL js/file-system-race #20).
    const loaded = await loadPlainMarkdown(absolute, { maxBytesPerFile });
    results.push(
      loaded === undefined
        ? { ...source, status: "excluded", content: "" }
        : {
            ...source,
            status: loaded.truncated ? "summarized" : "included",
            content: loaded.content,
          },
    );
  }
  return results;
}

function isExcluded(path: string, excludes: string[] | undefined): boolean {
  if (excludes === undefined) return false;
  return excludes.some((pattern) => matchesGlob(pattern, path));
}

function matchesGlob(pattern: string, path: string): boolean {
  // Simple glob: "**/.env" → path ends with ".env"; "**/secrets/**" → contains "/secrets/"
  if (pattern === path) return true;
  if (pattern.startsWith("**/") && pattern.endsWith("/**")) {
    const middle = pattern.slice(3, -3);
    return path.includes(middle);
  }
  if (pattern.startsWith("**/")) {
    return path.endsWith(pattern.slice(3));
  }
  if (pattern.endsWith("/**")) {
    return path.startsWith(pattern.slice(0, -3));
  }
  return false;
}

/** The source's path from the workspace root; nothing for a file outside it. */
function relativeSourcePath(cwd: string, path: string): { path?: string } {
  const fromRoot = relative(cwd, resolvePath(cwd, path));
  return fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)
    ? {}
    : { path: fromRoot };
}

function sameScope(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}
