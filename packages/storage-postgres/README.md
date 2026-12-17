# loopzero-storage-postgres

PostgreSQL storage for [`loopzero-sdk`](../sdk). It keeps an agent's sessions, long-term memory,
memory search index, usage records and background tasks in PostgreSQL instead of SQLite files and
JSON on the local disk.

Use it when several hosts serve the same agents, or when that data has to outlive the machine that
wrote it. An agent resumed on another host, with nothing on its disk, reads its history, memory and
usage back from the database.

## Install

```bash
pnpm add loopzero-storage-postgres pg
```

PostgreSQL 16 or newer. Vector search also needs the pgvector extension (`vector`); everything else
runs on a plain server.

## Sessions

```ts
import { Agent } from "loopzero-sdk";
import { PostgresSessionStore } from "loopzero-storage-postgres";

const sessionStore = new PostgresSessionStore({
  connectionString: process.env.DATABASE_URL,
  schemaName: "my_app",
});

const agent = await Agent.create({
  apiKey: process.env.OPENROUTER_API_KEY,
  model: { id: "openrouter/google/gemini-2.5-flash-lite" },
  local: { sessionStore },
});
```

- Records are stored as text, so a session reads back byte for byte what the SQLite store would.
  Each append is one transaction, ordered by a sequence number.
- One process writes a session at a time. The lease is a PostgreSQL advisory lock held for the
  session; a second writer gets `SessionBusyError`, and the server releases the lock when the
  holder's connection drops. Use a pooler in session mode: transaction mode breaks the lease.
- A read that cannot reach the database fails with `PostgresStorageError` instead of returning an
  empty history.

## Memory

`PostgresMemory` is a `MemoryAdapter`. Register it with the `postgresMemory()` plugin and the
agent's `memory.write` and `memory.recall` go to PostgreSQL:

```ts
import { postgresMemory } from "loopzero-storage-postgres";

const agent = await Agent.create({
  model: { id: "openai/gpt-4o-mini" },
  plugins: [postgresMemory({ connectionString: process.env.DATABASE_URL, embedder })],
});
```

- Without `embedder`, recall is full-text search (`simple` configuration, so names and identifiers
  match as written) and pgvector is never touched.
- With `embedder` (any `{ model, dimension, embed(texts) }`, such as an `EmbeddingRuntime` from
  `loopzero-sdk-memory`), each fact is embedded on write and recall is hybrid: keyword matches and
  the nearest vectors by cosine distance, scored `0.6 * vector + 0.4 * keyword` by default
  (`vectorWeight`, `textWeight`). Vectors are compared only with vectors of the same model. The
  vector search is exact, a scan of the user's embeddings, so it suits a personal or team store
  rather than millions of facts per user.
- The store creates the `vector` extension on first use when the role may. When it may not, the
  call fails with `PostgresExtensionUnavailableError`; run `CREATE EXTENSION vector;` once as a
  privileged role.
- A fact belongs to `ctx.userId` and, when given, a tenant, agent and session. Recall sees the
  user's facts in exactly the context's tenant; an agent or session in the context narrows it.
- Failures are `MemoryAdapterError` with `adapterId: "postgres"` (`invalid_input`, `not_found`,
  `network`, `unknown`), the database error as `cause`.

## Passages for retrieval

`PostgresVectorStore` is the SDK's `VectorStore` on pgvector: named indexes of vectors, each with its
text and metadata to filter by. [`loopzero-rag`](../rag) splits the documents and reranks what comes
back.

```ts
import { PostgresVectorStore } from "loopzero-storage-postgres";

const store = new PostgresVectorStore({ connectionString: process.env.DATABASE_URL });

await store.upsert("docs", [{ id: "guide#1", vector, text, metadata: { lang: "en" } }]);
const matches = await store.query("docs", { vector: question, limit: 5, filter: { lang: "en" } });
```

- The first vector of an index sets its dimension, and each index gets an HNSW index of its own.
  `vectorIndex: "exact"` compares every vector, and `efSearch` (default 100) sets the candidate list.
- With pgvector older than 0.8.0 and an HNSW index, a filter few records match can return fewer than
  `limit`.
- `backupPostgresStore` leaves these tables out. Embed the documents again, or back them up with
  `pg_dump`.

## Datasets and experiments

`PostgresEvalStore` keeps what [`runExperiment`](../sdk/README.md) records: the versions of a dataset,
each experiment and its rows. Any process on the same database continues an experiment by its id.

```ts
import { runExperiment, saveDataset } from "loopzero-sdk/eval";
import { PostgresEvalStore } from "loopzero-storage-postgres";

const store = new PostgresEvalStore({ connectionString: process.env.DATABASE_URL });
await saveDataset(store, "support", [{ input: "How do I reset my password?" }]);
await runExperiment({ id: "nightly-42", name: "nightly", store, dataset: { name: "support" }, scorers, agent });
```

## Memory search index

`PostgresMemoryIndexStore` keeps the SDK's memory index, the one behind `memory_search` and
`Memory.openIndex`, in PostgreSQL. Without it that index is a SQLite file at
`<memory root>/.index/memory.sqlite`; with it no such file is created.

```ts
import { PostgresMemoryIndexStore } from "loopzero-storage-postgres";

const indexStore = new PostgresMemoryIndexStore({ connectionString: process.env.DATABASE_URL });

const agent = await Agent.create({
  model: { id: "openai/gpt-4o-mini" },
  memory: { enabled: true, index: { store: indexStore } },
});

// Outside an agent:
const index = await Memory.openIndex({ cwd, store: indexStore });
```

- Search returns what the SQLite index returns for the same files. Keyword relevance is BM25 with
  the constants of SQLite FTS5's `bm25()`, over tokens cut the way FTS5's default tokenizer cuts
  them (letters and digits, case folded, Latin diacritics removed), and the query language is the
  same: words that must all appear, `"quoted phrases"`, `prefix*`, `OR` and `NOT`. Vectors are
  compared by L2 distance, as sqlite-vec does, and Chinese, Japanese and Korean queries fall back to
  a substring scan in both.
- With an embedding configured (`memory.index.embedding`), the store creates the `vector`
  extension on first use and builds an HNSW index (L2) per embedding dimension. Pass
  `vectorIndex: "exact"` for an exact scan, which returns the true nearest chunks as sqlite-vec
  does; `efSearch` (default 100) sets the HNSW candidate list. A change of embedding provider, model
  or dimension drops that root's vectors, and the next sync embeds every chunk again.
- Each memory root keeps its own rows, so the roots of many agents and users can share one schema.
- The markdown facts stay on disk. The index is derived from them and rebuilt by the next sync, so
  it is not part of a backup. Pass the same `memory` settings (with `index.store`) to
  `addMemoryFact` and `removeMemoryFact` and they keep the store current.
- `Agent.resume` does not save the store: pass it again, as `local.sessionStore` is. The agent never
  disposes it; call `indexStore.dispose()` when the process is done with it.
- Failures are `PostgresStorageError` naming the operation (`openIndex`, `readIndex`, `writeIndex`,
  `searchIndex`).

## Usage records

`PostgresUsageStore` implements the SDK's `local.usageStore`. The agent appends one record per run
that reported usage:

```ts
const usageStore = new PostgresUsageStore({ connectionString: process.env.DATABASE_URL });
const agent = await Agent.create({ model, local: { sessionStore, usageStore } });

await usageStore.summarize({ agentId: agent.agentId, from: startOfMonth });
// { runs, inputTokens, outputTokens, totalTokens, costUsd, unpricedRuns }
```

An append is idempotent per run id. `list(query)` returns records exactly as appended. The agent
never disposes this store; call `dispose()` when the process is done with it.

## Spend caps

`PostgresSpendLedger` is the `SpendLedger` of `loopzero-sdk-budget`. It reserves the cost of a
paid call under a cap per key and UTC period, shared by every process that uses the table. It lives
in its own entry, `loopzero-storage-postgres/spend`, because it loads `loopzero-sdk-budget` at
runtime. That package is an optional peer: install it to use `/spend`; the main entry works without it.

```ts
import { spendGate } from "loopzero-sdk-budget";
import { PostgresSpendLedger } from "loopzero-storage-postgres/spend";

const ledger = new PostgresSpendLedger({ connectionString, table: "video_spend" });
const result = await ledger.reserve(
  { key: "fal", costUsd: 0.8, tags: { project: "launch" } },
  { capUsd: 200, period: "utc-month" },
);
// { status: "reserved", reservation, spentUsd } or { status: "over_cap", spentUsd, capUsd }

const spend = spendGate(ledger, { key: "elevenlabs", capUsd: 50, period: "utc-month" });
```

A reservation takes an advisory lock on its key inside a transaction, sums the period and inserts
the row only when it fits, so racing processes never pass the cap together. Amounts are `NUMERIC`,
so the sum is exact. An entry without `at` uses the database clock. `table` (default
`loopzero_spend`) is 1 to 48 lowercase letters, digits or underscores; the table is created in
`schemaName` on first use. Spend tables are not part of a backup.

## Tasks

`PostgresTaskStore` backs the task registry, so every process sees the same tasks:

```ts
Task.configure({ customStore: new PostgresTaskStore({ connectionString }) });
```

`list` returns the newest tasks first. `update` holds the row lock while it applies the change, so
two processes updating one task never lose a write.

## Schema and migrations

Every store takes `connectionString` or `pool` (a `pg.Pool` you own; the store never ends a pool it
did not open) and `schemaName` (default `loopzero`). Stores of different families can share one
schema and one pool.

Each family (sessions, memory, memory vectors, memory index, memory index vectors, usage, tasks, workflows,
vectors, evals, and each spend table) has its own migration ledger in the schema, applied on first use under an advisory lock. A database migrated by a newer release fails
with `PostgresSchemaTooNewError`, and a migration recorded under a different name fails with
`PostgresSchemaDriftError`; both carry the `family`.

## Backup and restore

```ts
await backupPostgresStore({ connectionString, schemaName: "my_app", filePath: "my_app.ndjson" });
await restorePostgresStore({ connectionString, schemaName: "my_app_restored", filePath: "my_app.ndjson" });
```

A backup copies every family found in the schema from one `REPEATABLE READ` snapshot, so the stores
can keep working while it runs. The memory search index is left out: it is rebuilt from the markdown
files by the next sync. The file is JSON lines: a header with each family's schema version,
one line per row, and an end marker with the row count. It is written next to `filePath` and renamed
into place, so a failed backup leaves no partial file.

A restore creates the tables in the target schema and loads the file in one transaction. It refuses
a target that already holds data (`PostgresTargetNotEmptyError`), a truncated or foreign file
(`PostgresBackupFormatError`) and a backup from a newer release (`PostgresSchemaTooNewError`), and in
each case writes nothing. Generated columns (the full-text projection) are rebuilt by the database,
and sequences are moved past the restored rows.

## Moving from the local stores

```ts
await importSqliteSessions({ sqliteFilePath: "/data/sessions.db", target: sessionStore });
await importMarkdownMemory({ cwd, memory, context: { userId: "paulo" } });
```

`importSqliteSessions` reads a `SqliteSessionStore` file read-only and copies each agent's records in
order. It refuses, before copying anything, when one of those agents already has records in the
target. `importMarkdownMemory` copies the SDK's markdown memory (`listMemoryFacts`) and keeps each
fact's id, so running it again adds only new facts. Run both while nothing writes to either side.

## Limits

- The memory search index moves to PostgreSQL, but the markdown files it is built from stay on the
  local disk. Hosts that share one schema and one memory root path should share those files too, or
  give each host its own memory root.
- A tsvector keeps at most 256 positions per word and none past 16,383, so a word repeated more
  than 256 times in one chunk counts as 256. Chunks are split at about 800 characters, which keeps
  ordinary text well inside both limits.

## Tests

The suite runs against a real PostgreSQL when `LOOPZERO_PG_CONTRACT_URL` names one, for example a
`pgvector/pgvector:pg17` container on `127.0.0.1`. Without it, the tests that need a database are
skipped.
