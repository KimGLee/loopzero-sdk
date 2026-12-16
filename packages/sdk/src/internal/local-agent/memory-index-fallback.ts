import { ConfigurationError } from "../../errors.js";
import { diagFailure } from "../diagnostics.js";
import { globalSingleton } from "../global-singleton.js";
import { IndexManager } from "../memory/index-manager.js";
import type { OpenIndexOptions } from "../memory/index-manager-contract.js";
import type { MemoryIndex } from "../memory/memory-index.js";

/**
 * Open the memory index, and without vectors when embeddings are configured but the optional
 * `sqlite-vec` extension cannot load.
 *
 * Keyword search and direct reads need no vectors, so losing the extension costs semantic ranking,
 * not the two memory tools. The degradation is reported through `diagFailure`, once per process,
 * because an operator who configured embeddings would otherwise not learn that ranking is lexical.
 *
 * @internal
 */
export async function openIndexOrKeywordOnly(opts: OpenIndexOptions): Promise<MemoryIndex> {
  try {
    return await IndexManager.open(opts);
  } catch (cause) {
    if (!isSqliteVecUnavailable(cause) || opts.embedding === undefined) throw cause;
    warnOnce(cause.message);
    const { embedding: _vectorsNeedTheExtension, ...keywordOnly } = opts;
    return await IndexManager.open(keywordOnly);
  }
}

function isSqliteVecUnavailable(cause: unknown): cause is ConfigurationError {
  return cause instanceof ConfigurationError && cause.code === "sqlite_vec_unavailable";
}

function warnOnce(message: string): void {
  const warned = globalSingleton(
    "loopzero-sdk.memory.keyword-only-warned",
    () => new Set<string>(),
  );
  if (warned.has(message)) return;
  warned.add(message);
  diagFailure(
    `[loopzero-sdk] memory: embeddings are configured but sqlite-vec could not load, so memory_search uses keyword search only. ${message}\n`,
  );
}
