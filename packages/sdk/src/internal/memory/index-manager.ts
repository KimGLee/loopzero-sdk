import { createHash } from "node:crypto";

import type {
  MemoryIndexChunkRow,
  MemoryIndexSession,
  MemoryIndexTextMatch,
} from "../../types/memory-index-store.js";
import { diag } from "../diagnostics.js";
import { containsCjk } from "../persistence/fts5-sanitize.js";
import { syncCorpus } from "./corpus-sync.js";
import type { EmbeddingRuntime } from "./embedding-adapter.js";
import { LruEmbeddingCache } from "./embedding-cache.js";
import { defaultIndexPath, openMemoryDb } from "./index-db.js";
import {
  assertStoreIsTheOnlyLocation,
  assertValidBackend,
  openLanceIndex,
} from "./index-manager-dispatch.js";
import { blendScores, resolveWeights, truncateSnippet } from "./index-manager-helpers.js";
import type { SyncResult } from "./memory-index.js";
import { type MemoryIndex, parseSearchOptions } from "./memory-index.js";
import { type MemoryRoot, memoryIndexRoot, resolveMemoryRoot } from "./storage/memory-root.js";
import { SqliteIndexSession } from "./storage/sqlite-index-session.js";

// T4.1 — query-vector LRU cache (DR4 finding #1). Keyed by
// sha256(query); caches the embedding vector so repeated search
// queries skip the HTTP round-trip (p99 1.5-3s → ~0ms on hit).
// Process-wide singleton with bounded capacity (default 2000 queries).
const queryVectorCache = new LruEmbeddingCache(2000);

type IndexedHit = MemorySearchHit & { chunkId: number };

/**
 * Memory index manager (ADR D2). FTS5-only at Phase 3; vector index lands in
 * Phase 5.
 *
 * Lifecycle:
 *   const idx = await IndexManager.open({ cwd });
 *   await idx.sync();
 *   const hits = await idx.search("query");
 *   idx.close();
 *
 * @internal
 */

// T2.1 / ADR D433 — these types now live in `index-manager-contract.ts`
// to break the 3-cycle memory cluster. Re-exported here for back-compat
// with downstream importers that historically pulled from this file.
export type {
  IndexStatus,
  MemoryBackend,
  MemorySearchHit,
  OpenIndexOptions,
  SearchOptions,
} from "./index-manager-contract.js";

import type {
  IndexStatus,
  MemorySearchHit,
  OpenIndexOptions,
  SearchOptions,
} from "./index-manager-contract.js";

/**
 * The memory index: the markdown corpus under the memory root, chunked, searchable by keyword and,
 * when an embedding runtime is supplied, by vector.
 *
 * Where the rows live is a {@link MemoryIndexSession}. By default that is a SQLite file under the
 * memory root, with FTS5 for text matching and sqlite-vec for vectors; `store` puts them in another
 * engine (PostgreSQL through `loopzero-storage-postgres`) and no SQLite file is created. Everything
 * else is this class and is the same for every store: the corpus walk, the scoring, the hybrid
 * blend and the fallbacks, so a store changes where the index lives and not what a search returns.
 *
 * Open it with the static `open`, which is also the dispatch point for `backend: "lance"`. That
 * overload returns a `LanceMemoryAdapter`, not an `IndexManager`, so hold the result as
 * {@link MemoryIndex} unless you need this class specifically.
 *
 * Without an embedding runtime the index opens text-only and reports `backend: "fts-only"`; no
 * vector storage is created and search degrades to BM25 rather than failing. If the embedding
 * provider, model or dimension differs from what the index recorded, opening drops its vectors so
 * the next `sync()` re-embeds from scratch.
 *
 * `sync()` crawls the markdown corpus under the memory root, skipping files whose content hash has
 * not moved and re-chunking the rest. Nothing is indexed until it runs. `search()` runs both halves
 * and blends them per chunk, so a chunk found only by vector still appears with a text score of 0
 * and the other way round. When the keyword search throws, the text half falls back to a substring
 * scan and, for a non-CJK query, says so on the diagnostics sink. A CJK query that the keyword
 * search answers with zero rows falls back the same way, since a word tokenizer cannot segment CJK.
 *
 * Shared with `loopzero-sdk-memory`, which re-exports this class rather than copying it (#1068):
 * `Memory.openIndex` opens the index through that package when it is installed, so a second copy
 * there is the copy that runs.
 */
export class IndexManager implements MemoryIndex {
  private lastSyncMs: number | undefined;
  /** Counts measured at open and after each sync, for stores that cannot answer synchronously. */
  private countsSnapshot: { files: number; chunks: number };

  private readonly memoryRoot: MemoryRoot;
  private readonly session: MemoryIndexSession;
  private readonly embedding: EmbeddingRuntime | undefined;
  /** Set for the SQLite session only: it owns a file handle, and it can count synchronously. */
  private readonly sqlite: SqliteIndexSession | undefined;

  private constructor(parts: {
    memoryRoot: MemoryRoot;
    session: MemoryIndexSession;
    embedding: EmbeddingRuntime | undefined;
    initialCounts: { files: number; chunks: number };
    sqlite?: SqliteIndexSession;
  }) {
    this.memoryRoot = parts.memoryRoot;
    this.session = parts.session;
    this.embedding = parts.embedding;
    this.sqlite = parts.sqlite;
    this.countsSnapshot = parts.initialCounts;
  }

  /**
   * Open a memory index. Dispatches to SQLite (default), to the given `store`, or to Lance (opt-in
   * via `backend: "lance"`). See `openLanceIndex` for Lance-specific preconditions + typed errors.
   */
  static async open(opts: OpenIndexOptions & { backend: "lance" }): Promise<MemoryIndex>;
  static async open(
    opts: Omit<OpenIndexOptions, "backend"> | (OpenIndexOptions & { backend?: "sqlite-vec" }),
  ): Promise<IndexManager>;
  static async open(opts: OpenIndexOptions): Promise<MemoryIndex> {
    const backend = opts.backend ?? "sqlite-vec";
    assertValidBackend(backend);
    assertStoreIsTheOnlyLocation(opts);
    if (backend === "lance") return await openLanceIndex(opts);
    const memoryRoot = opts.memoryRoot ?? resolveMemoryRoot(opts.cwd);
    if (opts.store !== undefined) {
      const session = await opts.store.openIndex({
        memoryRoot,
        ...(opts.embedding !== undefined ? { embedding: identityOf(opts.embedding) } : {}),
      });
      return new IndexManager({
        memoryRoot,
        session,
        embedding: opts.embedding,
        initialCounts: await session.counts(),
      });
    }
    return await IndexManager.openSqliteInternal(opts, memoryRoot);
  }

  /** Internal SQLite-path open. */
  private static async openSqliteInternal(
    opts: OpenIndexOptions,
    memoryRoot: MemoryRoot,
  ): Promise<IndexManager> {
    // What gets INDEXED and where the DATABASE lives are two decisions, and they diverge —
    // for one directory, not for every directory (loopzero-sdk#554).
    //
    // The database stays in the project store when `memory.directory` names the directory the
    // Claude Code CLI manages, because that CLI has no index format and a binary there is an
    // artefact the partner does not understand inside a directory it owns
    // (`docs/memory-decisions.md` § 1). That argument covers exactly that directory.
    //
    // It does not reach a plain directory, and treating every root as if it did leaked: the index
    // holds `chunks.text` — the fact TEXT, which FTS5 needs — so leaving it in `<cwd>` while the
    // facts move writes one operator's personal store into every repository the agent runs in.
    const filePath = opts.filePath ?? defaultIndexPath(memoryIndexRoot(opts.cwd, memoryRoot));
    const session = new SqliteIndexSession(await openMemoryDb({ filePath }));
    if (opts.embedding !== undefined) {
      try {
        await session.enableVectors(identityOf(opts.embedding));
      } catch (cause) {
        // The database is open; a caller that retries without vectors opens it again.
        session.close();
        throw cause;
      }
    }
    return new IndexManager({
      memoryRoot,
      session,
      embedding: opts.embedding,
      initialCounts: session.countsNow(),
      sqlite: session,
    });
  }

  /** Walk the memory corpus + (re)index changed files. */
  // Declares `Promise<SyncResult>` rather than repeating the shape inline. The inline version was a
  // structural copy of the interface it implements, so widening `SyncResult` with `supported` left
  // this method silently no longer assignable to `MemoryIndex` — the compiler caught it, which is
  // the argument for naming the type instead of restating it.
  async sync(): Promise<SyncResult> {
    const counts = await syncCorpus(this.session, this.memoryRoot);
    const chunksEmbedded = await this.embedPendingChunks();
    this.countsSnapshot = await this.session.counts();
    this.lastSyncMs = Date.now();
    // `supported: true` — this implementer genuinely walks the corpus, so its counts are a
    // measurement rather than a placeholder. See SyncResult.supported.
    return { ...counts, chunksEmbedded, supported: true };
  }

  /** Embed every chunk that has no vector yet, in one batch. */
  private async embedPendingChunks(): Promise<number> {
    if (this.embedding === undefined) return 0;
    const pending = await this.session.chunksWithoutEmbedding();
    if (pending.length === 0) return 0;
    const vectors = await this.embedding.embed(pending.map((chunk) => chunk.text));
    const rows: Array<{ chunkId: number; vector: number[] }> = [];
    for (const [i, chunk] of pending.entries()) {
      const vector = vectors[i];
      if (vector !== undefined) rows.push({ chunkId: chunk.chunkId, vector });
    }
    await this.session.writeEmbeddings(rows);
    return pending.length;
  }

  async search(query: string, options: SearchOptions = {}): Promise<MemorySearchHit[]> {
    if (query.trim().length === 0) return [];
    const { maxResults, minScore } = parseSearchOptions(options);
    const textHits = await this.textSearch(query, maxResults * 2);
    const vectorHitsById = await this.vectorSearchById(query, maxResults * 2);
    const combined = await this.combineHybridScores(textHits, vectorHitsById, options);
    return combined
      .filter((h) => h.score >= minScore)
      .filter((h) => options.sources === undefined || options.sources.includes(h.source))
      .slice(0, maxResults);
  }

  status(): IndexStatus {
    // SQLite counts live; another store reports what it counted at open or after the last sync.
    const { files, chunks } = this.sqlite?.countsNow() ?? this.countsSnapshot;
    const status: IndexStatus = {
      backend: this.embedding !== undefined ? "hybrid" : "fts-only",
      filesIndexed: files,
      chunksIndexed: chunks,
      // Counted by the store (SELECT COUNT(*)), not placeholders.
      countsExact: true,
    };
    if (this.lastSyncMs !== undefined) status.lastSyncMs = this.lastSyncMs;
    return status;
  }

  // ───── search internals ──────────────────────────────────────────────

  private async textSearch(query: string, limit: number): Promise<IndexedHit[]> {
    let matches: MemoryIndexTextMatch[];
    try {
      matches = await this.session.textSearch(query, limit);
    } catch (err) {
      // T4.8 — CJK fallback: a word tokenizer chokes on CJK characters (no word boundaries).
      // Instead of returning empty, fall back to a substring search, which handles CJK correctly
      // (slower but correct). ADR D64 documents the trigram-routing deferral.
      //
      // GATED on the condition it was written for, and reported otherwise. The catch used to be
      // unconditional, so a corrupt database, a missing full-text table and a disk error all
      // became a substring scan returning plausible hits at a hardcoded 0.5 — degraded relevance
      // with no signal that anything had failed. The fallback still runs, because returning
      // nothing would be worse; what changes is that the operator learns the query is not being
      // answered by the index.
      if (!containsCjk(query)) {
        diag(
          `memory FTS query failed for a non-CJK query and fell back to a LIKE scan — relevance is ` +
            `degraded and the index may be missing or corrupt: ${
              err instanceof Error ? err.message : String(err)
            }`,
        );
      }
      return this.substringFallback(query, limit);
    }
    // A healthy keyword index does not throw on a CJK term: its tokenizer has no CJK word
    // boundaries, so the query matches nothing and returns zero rows. Treat that as the case the
    // substring scan is for.
    if (matches.length === 0 && containsCjk(query)) return this.substringFallback(query, limit);
    return matches.map((match) => {
      const relevance = Math.max(0, match.relevance);
      return toHit(match, relevance / (1 + relevance));
    });
  }

  /**
   * T4.8 — substring fallback for CJK and other scripts a word tokenizer cannot segment. Slower
   * (a scan) but correct for any Unicode input. Returns the same shape as `textSearch`.
   */
  private async substringFallback(query: string, limit: number): Promise<IndexedHit[]> {
    const rows = await this.session.substringSearch(query, limit);
    // A substring match has no relevance score: use a neutral midpoint.
    return rows.map((row) => toHit(row, 0.5));
  }

  private async vectorSearchById(
    query: string,
    limit: number,
  ): Promise<Map<number, { vectorScore: number }>> {
    if (this.embedding === undefined) return new Map();
    // T4.1 — query-vector LRU cache. The embed call is the p99 hottest
    // path (1.5-3s per hit). Cache by sha256(query) so repeated queries
    // skip the HTTP round-trip entirely. The embedding cache (T4.4
    // globalEmbeddingCache) catches text-level dedup; this catches the
    // query-level search-result dedup on top.
    const cacheKey = createHash("sha256").update(query).digest("hex");
    const cached = queryVectorCache.get(cacheKey);
    const queryVec = cached ?? (await this.embedding.embed([query]))[0];
    if (queryVec === undefined) return new Map();
    if (cached === undefined) queryVectorCache.set(cacheKey, queryVec);
    const rows = await this.session.nearestChunks(queryVec, limit);
    // L2 distance: lower = closer. Normalize to 0..1 with higher = better.
    const out = new Map<number, { vectorScore: number }>();
    for (const row of rows) {
      out.set(row.chunkId, { vectorScore: 1 / (1 + Math.max(0, row.distance)) });
    }
    return out;
  }

  private async combineHybridScores(
    textHits: IndexedHit[],
    vectorHitsById: Map<number, { vectorScore: number }>,
    options: SearchOptions,
  ): Promise<MemorySearchHit[]> {
    const weights = resolveWeights(options);
    const merged = await this.mergeHits(textHits, vectorHitsById);
    const combined = [...merged.values()].map((hit) =>
      blendScores(hit, vectorHitsById.get(hit.chunkId)?.vectorScore ?? 0, weights),
    );
    return combined.sort((a, b) => b.score - a.score);
  }

  private async mergeHits(
    textHits: IndexedHit[],
    vectorHitsById: Map<number, { vectorScore: number }>,
  ): Promise<Map<number, IndexedHit>> {
    const merged = new Map<number, IndexedHit>();
    for (const hit of textHits) merged.set(hit.chunkId, hit);
    const missingIds = [...vectorHitsById.keys()].filter((id) => !merged.has(id));
    if (missingIds.length > 0) {
      for (const row of await this.session.chunksById(missingIds)) {
        merged.set(row.chunkId, toHit(row, 0));
      }
    }
    return merged;
  }

  /** Release the SQLite handle. A store session holds nothing: the store owns its connections. */
  close(): void {
    this.sqlite?.close();
  }
}

function identityOf(runtime: EmbeddingRuntime): {
  providerId: string;
  model: string;
  dimension: number;
} {
  return { providerId: runtime.id, model: runtime.model, dimension: runtime.dimension };
}

/** A stored chunk as a search hit with `textScore` (and, before blending, `score`) set. */
function toHit(row: MemoryIndexChunkRow, textScore: number): IndexedHit {
  const citation = `${row.relPath}:${row.startLine}-${row.endLine}`;
  return {
    chunkId: row.chunkId,
    path: row.relPath,
    startLine: row.startLine,
    endLine: row.endLine,
    score: textScore,
    textScore,
    snippet: truncateSnippet(row.text),
    source: row.source,
    citation,
  };
}
