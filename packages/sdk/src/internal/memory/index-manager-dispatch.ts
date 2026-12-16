/**
 * Dispatch helpers for `IndexManager.open`. Extracted to keep
 * `index-manager.ts` under the G8 400-LoC budget (lancedb-backend-ship-v1-1).
 *
 * Internal module, not part of the public API.
 */

import { ConfigurationError } from "../../errors.js";
import type { MemoryBackend, OpenIndexOptions } from "./index-manager-contract.js";
import { LanceIndex } from "./lance-index.js";
import { LanceMemoryAdapter } from "./lance-memory-adapter.js";
import type { MemoryIndex } from "./memory-index.js";

/** Valid backend identifiers — runtime guard against TS-narrowing escapes (EC-1). */
export const VALID_BACKENDS: readonly MemoryBackend[] = ["sqlite-vec", "lance"];

/**
 * EC-1: runtime guard for `opts.backend`. TS union is compile-time only;
 * consumers passing JS `as any` typos must hit a typed error, not silent
 * SQLite fallback.
 */
export function assertValidBackend(backend: string): asserts backend is MemoryBackend {
  if (!VALID_BACKENDS.includes(backend as MemoryBackend)) {
    throw new ConfigurationError(
      `Invalid memory backend "${backend}". Valid values: ${VALID_BACKENDS.join(", ")}.`,
      { code: "invalid_memory_backend" },
    );
  }
}

/**
 * A `store` names where the index lives, and so do `filePath` and `backend: "lance"`. Accepting
 * both would leave one of them silently ignored, so the pair is refused before anything opens.
 */
export function assertStoreIsTheOnlyLocation(opts: OpenIndexOptions): void {
  if (opts.store === undefined) return;
  const other =
    opts.filePath !== undefined
      ? "filePath"
      : opts.backend === "lance"
        ? 'backend: "lance"'
        : undefined;
  if (other === undefined) return;
  throw new ConfigurationError(
    `A memory index store was given together with ${other}. Both say where the index lives; ` +
      "pass one of them.",
    { code: "memory_index_store_conflict" },
  );
}

/**
 * Lance-path open. Throws `lance_requires_embedding` when no embedding
 * runtime is provided (Lance is vector-only — no FTS fallback).
 * Surfaces `lance_backend_unavailable` from LanceIndex.open when peer
 * dep is absent.
 */
export async function openLanceIndex(opts: OpenIndexOptions): Promise<MemoryIndex> {
  if (opts.embedding === undefined) {
    throw new ConfigurationError(
      "Lance backend requires an embedding runtime. Pass `embedding: { provider, model, apiKey }` in Memory.create options (or omit `backend` to use SQLite default).",
      { code: "lance_requires_embedding" },
    );
  }
  const lance = await LanceIndex.open({
    cwd: opts.cwd,
    embedding: opts.embedding,
    ...(opts.memoryRoot !== undefined ? { memoryRoot: opts.memoryRoot } : {}),
    ...(opts.filePath !== undefined ? { storagePath: opts.filePath } : {}),
  });
  return new LanceMemoryAdapter(lance);
}
