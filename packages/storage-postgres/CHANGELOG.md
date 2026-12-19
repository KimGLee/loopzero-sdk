# Changelog

## 0.8.0

### Minor Changes

- [`41d6299`](https://github.com/getloopscale/loopzero-sdk/commit/41d62998d3191a4967d9603b448b39a4f06f0ed4) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `Task.submit` with one id from two processes sharing a task store now runs the work once. `TaskStore` gains the optional `insertIfAbsent(handle)`, which stores the handle only when the id is free, as one atomic step, and returns `{ inserted, handle }` with the handle the store holds. `InMemoryTaskStore`, `JsonFileTaskStore` (an exclusive file create) and `PostgresTaskStore` (`INSERT ... ON CONFLICT DO NOTHING`) implement it, and `Task.submit` uses it when the store has it. A custom store without it keeps the older behavior: one submit per id in each process. `JsonFileTaskStore.insertIfAbsent` throws the new `TaskStoreUnreadableError` when the task's file exists but does not parse, instead of replacing it ([#177](https://github.com/getloopscale/loopzero-sdk/issues/177)).

### Patch Changes

- Updated dependencies [[`e878b6d`](https://github.com/getloopscale/loopzero-sdk/commit/e878b6d50270bab14b55da77f31a34a0a34b7835), [`41d6299`](https://github.com/getloopscale/loopzero-sdk/commit/41d62998d3191a4967d9603b448b39a4f06f0ed4), [`e878b6d`](https://github.com/getloopscale/loopzero-sdk/commit/e878b6d50270bab14b55da77f31a34a0a34b7835)]:
  - loopzero-sdk@0.14.0

## 0.7.0

### Minor Changes

- [`788faf3`](https://github.com/getloopscale/loopzero-sdk/commit/788faf343802dda91a6d400dd4701dcdd6daf431) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `Workflow.listRuns()` names where a failed run broke. Each entry of a failed run carries `failedStepId`, the step whose failure ended it, and `error` (`{ name, message }`), so a dashboard no longer loads every snapshot to show them. A resume that completes the step drops `failedStepId`. `WorkflowSnapshot` gains the optional `failedStepId`, and `WorkflowSnapshotListing` gains `failedStepId` and `error`; a custom snapshot store copies both into its listing, as the built-in store and `loopzero-storage-postgres` now do ([#165](https://github.com/getloopscale/loopzero-sdk/issues/165)).

### Patch Changes

- Updated dependencies [[`f16c32e`](https://github.com/getloopscale/loopzero-sdk/commit/f16c32e1accd2ee6796e842123ea481049521cb6), [`ce5350e`](https://github.com/getloopscale/loopzero-sdk/commit/ce5350eea4fc84ec3c707911f03cedf497e2e250), [`788faf3`](https://github.com/getloopscale/loopzero-sdk/commit/788faf343802dda91a6d400dd4701dcdd6daf431), [`50dd147`](https://github.com/getloopscale/loopzero-sdk/commit/50dd147648654d4b6efaae3aebdec09b0a192f0f), [`3d2da79`](https://github.com/getloopscale/loopzero-sdk/commit/3d2da799e69c241d9e2f912c049cb816952e31d7), [`b71ef44`](https://github.com/getloopscale/loopzero-sdk/commit/b71ef447cc8b804d421a96a0f959a46b95bbabe9), [`f16c32e`](https://github.com/getloopscale/loopzero-sdk/commit/f16c32e1accd2ee6796e842123ea481049521cb6), [`bedb99e`](https://github.com/getloopscale/loopzero-sdk/commit/bedb99e0357c41272d7f56d3bf50a30b69b1e2b0), [`8adee15`](https://github.com/getloopscale/loopzero-sdk/commit/8adee15cf2df9c87a75cd396eaa219ecc835e188)]:
  - loopzero-sdk@0.13.0

## 0.6.1

### Patch Changes

- Updated dependencies [[`0182eef`](https://github.com/getloopscale/loopzero-sdk/commit/0182eef2d8a8496fb15fdb2a50fcd3e357d398b4), [`f70610d`](https://github.com/getloopscale/loopzero-sdk/commit/f70610d1f20bf3c724b28a793b16f4308eebffdb)]:
  - loopzero-sdk@0.12.0

## 0.6.0

### Minor Changes

- [`98f8805`](https://github.com/getloopscale/loopzero-sdk/commit/98f8805e324e2dfe2e6e64e19e3914a05585b7d1) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `loopzero-sdk-budget` gets a ledger for spend that is paid before the call, with a cap per key and UTC calendar period.
  
  - `SpendLedger` reserves a cost with `reserve(entry, { capUsd, period })` and answers `reserved` with the reservation, or `over_cap` without recording anything. `release(id)` gives a reservation back, and releasing it again does nothing. `spent(key, period, now?)` reads the period's total.
  - `SpendPeriod` is `"utc-day"` or `"utc-month"`. `periodBounds(period, now)` gives its start (inclusive) and end (exclusive) in UTC. It is a separate type from the core `BudgetWindow`, so the core package does not change.
  - `createMemorySpendLedger({ now? })` keeps reservations in one process and takes a clock for tests.
  - `assertSpendInputs(entry, cap)` is the input check every ledger runs: a non-empty key, a finite non-negative cost and cap, and a known period. It throws `RangeError`.
  - `reserveOrThrow` throws `SpendCapExceededError` (code `spend_cap_exceeded`) in place of `over_cap`.
  - `spendGate(ledger, { key, capUsd, period, tags? })` has the shape of `SpendGate` from `loopzero-sdk-tools/voice`, so `createCachedSpeech` can pay under the cap. Neither package depends on the other.
  
  `loopzero-storage-postgres` gets `PostgresSpendLedger` in a new entry, `loopzero-storage-postgres/spend`. It is the same ledger for every process that shares a table. A reservation takes an advisory lock on its key in a transaction, sums the period and inserts the row only when it fits, so racing processes never pass the cap. Amounts are stored as `NUMERIC`. The table (`table`, default `loopzero_spend`) is created on first use and its name is checked as a SQL identifier. The entry loads `loopzero-sdk-budget` at runtime, which is a new optional peer dependency: install it to use `/spend`. The main entry does not load it.

### Patch Changes

- Updated dependencies [[`98f8805`](https://github.com/getloopscale/loopzero-sdk/commit/98f8805e324e2dfe2e6e64e19e3914a05585b7d1)]:
  - loopzero-sdk-budget@0.3.0

## 0.5.1

### Patch Changes

- Updated dependencies [[`98bab4d`](https://github.com/getloopscale/loopzero-sdk/commit/98bab4dac7c5dd61daabcd0061861614953feaa0)]:
  - loopzero-sdk@0.11.0

## 0.5.0

### Minor Changes

- [`88738dc`](https://github.com/getloopscale/loopzero-sdk/commit/88738dc6fc800942cb1e9cee6bedfc100531b066) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - A cancel from another process now stops a running task that never calls `ctx.emit`. `TaskStore` gains an optional `subscribeCancelRequests(listener, onError)`, and the task registry subscribes to it while it owns a task, so the owner aborts the task's signal as soon as the store reports `cancelRequested`. Before, the owner read the flag only when the task started and on each `ctx.emit`, so a quiet task ran to the end. `InMemoryTaskStore` reports from `update`, `JsonFileTaskStore` watches its directory with `fs.watch`, and `PostgresTaskStore` sends `pg_notify` in the transaction that sets the flag and holds one pooled connection per subscription for `LISTEN`. A failed watch reaches the registry's diagnostics as `TaskCancelWatchError` (or `PostgresStorageError` with operation `listenTask`), and the Postgres subscription reconnects with a backoff. A custom store without the method compiles and behaves as before ([#136](https://github.com/getloopscale/loopzero-sdk/issues/136)).
  
  Behavior change: `Task.cancel` on a task that another process runs now returns `{ cancelled: false, alreadyTerminal: false, requested: true }`. It used to return `cancelled: true` although the task was still running; check `requested` to tell that case apart ([#136](https://github.com/getloopscale/loopzero-sdk/issues/136)).

### Patch Changes

- Updated dependencies [[`f44d76d`](https://github.com/getloopscale/loopzero-sdk/commit/f44d76dc1d62750614bfc4264aca4f3e264b63c1), [`9a107fc`](https://github.com/getloopscale/loopzero-sdk/commit/9a107fcf0b2211b43697916d1f4bea65893fc279), [`a76ed0d`](https://github.com/getloopscale/loopzero-sdk/commit/a76ed0d76d3b28b057a22633640c484bfc15ec8b), [`4fc45fb`](https://github.com/getloopscale/loopzero-sdk/commit/4fc45fba411d922622a8f8a53b0dd6fb62730e8c), [`3e300e5`](https://github.com/getloopscale/loopzero-sdk/commit/3e300e5fee1514fe2616f4ea52c2039ee893d483), [`8fc8938`](https://github.com/getloopscale/loopzero-sdk/commit/8fc8938a1c31cf362d205906e0283f0a2591fd98), [`ff9ee26`](https://github.com/getloopscale/loopzero-sdk/commit/ff9ee2649e80ed16698c2de9737305c3174cdd84), [`e4814c7`](https://github.com/getloopscale/loopzero-sdk/commit/e4814c77c01e1ae0ed9e5876e05efed310643805), [`de9a32b`](https://github.com/getloopscale/loopzero-sdk/commit/de9a32b8e55e11bb25799c7465d4faaaed4368d3), [`9272dff`](https://github.com/getloopscale/loopzero-sdk/commit/9272dff62507cba38937224d1430d6d0a26883eb), [`71a6ad1`](https://github.com/getloopscale/loopzero-sdk/commit/71a6ad12951c8ead5499893789116e5c0d624abf), [`3595c01`](https://github.com/getloopscale/loopzero-sdk/commit/3595c013bf98568fcdbed1e506522bc15dfc3cb8), [`98e8028`](https://github.com/getloopscale/loopzero-sdk/commit/98e8028e04cfa67e5ea1dfe355869e7624f460ad), [`22deb8c`](https://github.com/getloopscale/loopzero-sdk/commit/22deb8c796df1c7a10f8b511d97acb52ae3b0e54), [`88738dc`](https://github.com/getloopscale/loopzero-sdk/commit/88738dc6fc800942cb1e9cee6bedfc100531b066), [`612cb0a`](https://github.com/getloopscale/loopzero-sdk/commit/612cb0a2594ee7533e77836ba110722ce03670b2)]:
  - loopzero-sdk@0.10.0

## 0.4.1

### Patch Changes

- Updated dependencies [[`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`3e10aac`](https://github.com/getloopscale/loopzero-sdk/commit/3e10aac641b8a276b5fd14e733a6a08649ee7367), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`a28b964`](https://github.com/getloopscale/loopzero-sdk/commit/a28b964b0580127dc1ec6190c531658b9aa6a7ef), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`bd0a356`](https://github.com/getloopscale/loopzero-sdk/commit/bd0a3565cd95e460f6feb42a68257feef9a7924a), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`75e8bc3`](https://github.com/getloopscale/loopzero-sdk/commit/75e8bc3a9f8b1bc6157ba03d6a21f062c31a079a), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`2e57fa6`](https://github.com/getloopscale/loopzero-sdk/commit/2e57fa6453a0fb4b171d7672b78da1dbd765a21d), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`c08bb7b`](https://github.com/getloopscale/loopzero-sdk/commit/c08bb7b6f9e7241408878a323a1428f5d170ac90), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`a28b964`](https://github.com/getloopscale/loopzero-sdk/commit/a28b964b0580127dc1ec6190c531658b9aa6a7ef)]:
  - loopzero-sdk@0.9.0

## 0.4.0

### Minor Changes

- [`ef1c187`](https://github.com/getloopscale/loopzero-sdk/commit/ef1c187953d3380233d2f30806510f019dc7ea68) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Datasets have versions and experiments can continue in another process ([#49](https://github.com/getloopscale/loopzero-sdk/issues/49)). `saveDataset` keeps each version of a dataset, and `runExperiment` in `loopzero-sdk/eval` records the version it ran on, the version of each scorer and every row as it ends; the same `id` runs only what is missing. `FileEvalStore` and `InMemoryEvalStore` ship with the SDK, and `loopzero-storage-postgres` adds `PostgresEvalStore`, which its backups include. `EvalRun.scoreFailures` lists the scorers that threw.

- [`5170eda`](https://github.com/getloopscale/loopzero-sdk/commit/5170eda91f46c7da1b6d9e589a63ad38bbd315bb) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The oldest supported Node is 22.19. It was 22.12, and libraries these packages work with, `@vercel/sandbox` 5 among them, no longer load there.

- [`896be4f`](https://github.com/getloopscale/loopzero-sdk/commit/896be4fe864afc6424b87f562487f3e7035b9a1c) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Retrieval for agents, in the new package `loopzero-rag` ([#46](https://github.com/getloopscale/loopzero-sdk/issues/46)). `chunk` splits text, markdown at its headings and source code between declarations. `VectorStore`, a contract in `loopzero-sdk`, has stores in memory, on LanceDB (`loopzero-rag/lancedb`) and on pgvector (`PostgresVectorStore` in `loopzero-storage-postgres`), all with metadata filters. `rerank` reorders matches with your scorer, `extractMetadata` and `modelExtractor` describe passages, and `PassageGraph` reaches passages that look nothing like the question through the ones that do.

- [`569bee0`](https://github.com/getloopscale/loopzero-sdk/commit/569bee026352e12898343dcbe9824200c26e83a2) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - A workflow run with `durability: "step"` can be taken over by another worker after a deploy or a crash ([#39](https://github.com/getloopscale/loopzero-sdk/issues/39)). `workflow.recover()` continues the runs whose worker died, from the step after the last checkpoint, and leaves failed and cancelled runs alone. On a store with leases (`backend: "memory"` and `PostgresWorkflowSnapshotStore`, which adds the `workflow_leases` table in schema version 2) one worker at a time holds a run, for `persistence.leaseMs` renewed while it goes on, and a write from a worker that lost the run is refused: that run ends as `failed` with `WorkflowLeaseLostError`. `WorkflowSnapshotStore.leases` is optional, so a store you wrote keeps working with the per-process lock.
  
  With `durability: "step"`, on every backend, a run is now stored before its first step, so its input has to be JSON, and `listRuns()` reports it with `currentStepId: ""` until that step completes. Resuming a suspended run keeps its snapshot until the next checkpoint instead of deleting it first.

### Patch Changes

- Updated dependencies [[`6f2cf9d`](https://github.com/getloopscale/loopzero-sdk/commit/6f2cf9d02979be8f18de47bd5f0c5a5958a443e6), [`ef1c187`](https://github.com/getloopscale/loopzero-sdk/commit/ef1c187953d3380233d2f30806510f019dc7ea68), [`ef1c187`](https://github.com/getloopscale/loopzero-sdk/commit/ef1c187953d3380233d2f30806510f019dc7ea68), [`d03f0b7`](https://github.com/getloopscale/loopzero-sdk/commit/d03f0b72e21d0f2cf938b45a80cb8a4ec7b74ea2), [`92c93b9`](https://github.com/getloopscale/loopzero-sdk/commit/92c93b92712166e3328ffb165eb94ec95d56cbef), [`b4d015d`](https://github.com/getloopscale/loopzero-sdk/commit/b4d015d22dc98f10bf3e926fbf2ff706dd2c4333), [`1b7fb5c`](https://github.com/getloopscale/loopzero-sdk/commit/1b7fb5c5d1e8366e25983427402fac38cd884d73), [`f2842c8`](https://github.com/getloopscale/loopzero-sdk/commit/f2842c88636959e5d25ab73704e35346410f2aef), [`f2842c8`](https://github.com/getloopscale/loopzero-sdk/commit/f2842c88636959e5d25ab73704e35346410f2aef), [`5170eda`](https://github.com/getloopscale/loopzero-sdk/commit/5170eda91f46c7da1b6d9e589a63ad38bbd315bb), [`896be4f`](https://github.com/getloopscale/loopzero-sdk/commit/896be4fe864afc6424b87f562487f3e7035b9a1c), [`896be4f`](https://github.com/getloopscale/loopzero-sdk/commit/896be4fe864afc6424b87f562487f3e7035b9a1c), [`6f2cf9d`](https://github.com/getloopscale/loopzero-sdk/commit/6f2cf9d02979be8f18de47bd5f0c5a5958a443e6), [`569bee0`](https://github.com/getloopscale/loopzero-sdk/commit/569bee026352e12898343dcbe9824200c26e83a2), [`578446c`](https://github.com/getloopscale/loopzero-sdk/commit/578446cfd603520d75c366f10992c57d3f0443fe)]:
  - loopzero-sdk@0.8.0

## 0.3.0

### Minor Changes

- [`3537a3e`](https://github.com/getloopscale/loopzero-sdk/commit/3537a3ed76dabbb4580ce58902f3dcf1bf4d9812) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Fork and own sessions in any `SessionStore` ([#35](https://github.com/getloopscale/loopzero-sdk/issues/35)). `SessionStore.forkRecords(source, target, options?)` copies a session, or the part `beforeRecordIndex`, `sinceLastCompaction` or `filter: { since, until, recordIds }` selects, into a target that has no records; a kept record whose parent was left out is linked to its nearest kept ancestor, the source is never written, and a target with records is refused with `SessionForkError` (`session_fork_target_exists`). `selectForkedRecords` is the rule every store applies. `readOwner` and `writeOwner` keep a session's owner beside its records: `local.sessionOwnerId` records it on a new session and refuses a session another owner holds (`SessionOwnerError`, `session_owner_mismatch`), and `transferSession(store, id, ownerId, { policy })` moves it only when the policy allows, refusing a call with no policy. The file, SQLite, in-memory and PostgreSQL stores implement all three; PostgreSQL adds the `session_owners` table in schema version 2, which backups now carry. `forkTranscript` is unchanged.

### Patch Changes

- Updated dependencies [[`b497c19`](https://github.com/getloopscale/loopzero-sdk/commit/b497c1971b41840d56e75b63e758da51921135cf), [`f7b3a8e`](https://github.com/getloopscale/loopzero-sdk/commit/f7b3a8e2982c3be3c9da30fbc442bb6c80f5153c), [`3537a3e`](https://github.com/getloopscale/loopzero-sdk/commit/3537a3ed76dabbb4580ce58902f3dcf1bf4d9812)]:
  - loopzero-sdk@0.7.0

## 0.2.0

### Minor Changes

- [`282d71d`](https://github.com/getloopscale/loopzero-sdk/commit/282d71d2fb37975aef72094d8bbfcb8dc7a18ef7) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Add `PostgresDeliveryLedger`, a record in PostgreSQL of which inbound deliveries were already handled. It has the shape of `DeliveryLedger` from `loopzero-gateway`, so a trigger or a Raft adapter that shares it answers a sender's retry once across restarts and processes. A claim is one statement on the database clock, so two concurrent claims of a key cannot both win (getloopscale/loopzero-gateways#14).

- [`fcd5787`](https://github.com/getloopscale/loopzero-sdk/commit/fcd57874ea21fa7126cd36504f41dd375880988f) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Workflows can keep their snapshots in a store the application owns: `persistence: { backend: "store", store }`, with `WorkflowSnapshotStore`, `WorkflowSnapshotListing` and `WorkflowHistoryEntry` now public in `loopzero-sdk/workflow`. `Workflow.create()` refuses `backend: "store"` without a store. `loopzero-storage-postgres` adds `PostgresWorkflowSnapshotStore`, so a run suspended in one process resumes in another that opens the same schema; its tables are included in backups ([#29](https://github.com/getloopscale/loopzero-sdk/issues/29)).

### Patch Changes

- Updated dependencies [[`1c5e80c`](https://github.com/getloopscale/loopzero-sdk/commit/1c5e80cdcf2b827881afe46960d07dffd4fff31a), [`5daa029`](https://github.com/getloopscale/loopzero-sdk/commit/5daa02922a39afd2e6e8b0b24b113ea1b5f33b10), [`c01c519`](https://github.com/getloopscale/loopzero-sdk/commit/c01c519d993dbafd8ba95e570bb6eebd1285b6a4), [`4c7cdeb`](https://github.com/getloopscale/loopzero-sdk/commit/4c7cdeb50c2c007ba44db433724706c3bd45f5fe), [`16ceac2`](https://github.com/getloopscale/loopzero-sdk/commit/16ceac26e4aefd7b20f51cf5b4ff68135c6cb906), [`e196536`](https://github.com/getloopscale/loopzero-sdk/commit/e196536347487dab468820f6e0172b3d1c66063a), [`fcd5787`](https://github.com/getloopscale/loopzero-sdk/commit/fcd57874ea21fa7126cd36504f41dd375880988f)]:
  - loopzero-sdk@0.6.0

## 0.1.4

### Patch Changes

- [`a06d5af`](https://github.com/getloopscale/loopzero-sdk/commit/a06d5af29777c5a10cf7bd59e2c0ab02470d1a9f) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - A CommonJS project that checks library types (`skipLibCheck: false`) now compiles against these packages under `module: node16` ([#20](https://github.com/getloopscale/loopzero-sdk/issues/20)). The `.d.cts` entries imported the per-module `.d.ts` files, which TypeScript reads as ES modules because the packages are `"type": "module"`, so `import { Agent } from "loopzero-sdk"` in such a project failed with 95 TS1479 errors on 0.5.0 (0.4.5 already had 9 on `loopzero-sdk/workflow`). Every module a CommonJS entry reaches now has its own `.d.cts`. In `loopzero-acp/client`, the types of `@agentclientprotocol/sdk`, which publishes ES module types only, are imported with `resolution-mode: "import"`, which needs TypeScript 5.3 or later. ES module projects and exported types are unchanged.

## 0.1.3

### Patch Changes

- [`9be182c`](https://github.com/getloopscale/loopzero-sdk/commit/9be182ce029a3d66401918a5bc60e34d51c20c90) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The type declarations are now one `.d.ts` file per source module, written by TypeScript 7, in place of one bundled file per entry point. The exported names and their types are the same: a comparison of every entry point under `moduleResolution: node16`, before and after, found no export added or removed and no type changed. What a reader can notice is the layout under `dist/` (in `loopzero-sdk-tools` the per-module files sit under `dist/types/`) and the editor tooltip of 19 exports. The bundler had attached the comment at the top of their source file to the first declaration below it, so `EvictReason` described itself as the live agent cache and `AsyncSemaphore` carried an `@internal` tag. Each of the 19 now has its own description.
- Updated dependencies [[`cb55836`](https://github.com/getloopscale/loopzero-sdk/commit/cb55836ef006b1c9bbb0c776f71a69ca0d4f9d84), [`9be182c`](https://github.com/getloopscale/loopzero-sdk/commit/9be182ce029a3d66401918a5bc60e34d51c20c90)]:
  - loopzero-sdk@0.5.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`c8508a9`](https://github.com/getloopscale/loopzero-sdk/commit/c8508a9ac97c23870d716e5f5c67ad8ba3d4c375), [`6be7080`](https://github.com/getloopscale/loopzero-sdk/commit/6be7080200d17c95c041a57fad49a83bb14a9665), [`2aecb75`](https://github.com/getloopscale/loopzero-sdk/commit/2aecb7598943e9c975ff66a9eac3b42a3dd3a9e8), [`0e5af12`](https://github.com/getloopscale/loopzero-sdk/commit/0e5af12a1576359e0a00443f11fef4f370c656da), [`f359e2d`](https://github.com/getloopscale/loopzero-sdk/commit/f359e2d752d9bc0ef369dac27459ab552ec97c50), [`4677c68`](https://github.com/getloopscale/loopzero-sdk/commit/4677c68cbe3e3986e837f209cd0b983a98e6e3ad), [`0fd2897`](https://github.com/getloopscale/loopzero-sdk/commit/0fd28979cc1434566b168dac6fa2ed8345d6331c), [`f8d60b4`](https://github.com/getloopscale/loopzero-sdk/commit/f8d60b46d6f2c632f7aea07663cd27bbc7de9eb3), [`4ad5c18`](https://github.com/getloopscale/loopzero-sdk/commit/4ad5c18c0615b7bfbf60e9f31254e721f65474a4), [`5bd6943`](https://github.com/getloopscale/loopzero-sdk/commit/5bd694389d9bbb444da4dcb06e3163a8a0caa614), [`0e5af12`](https://github.com/getloopscale/loopzero-sdk/commit/0e5af12a1576359e0a00443f11fef4f370c656da), [`d7122c6`](https://github.com/getloopscale/loopzero-sdk/commit/d7122c6c1030d04ee71924550fa8a42f9b92c975)]:
  - loopzero-sdk@0.4.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`9c5b093`](https://github.com/getloopscale/loopzero-sdk/commit/9c5b0931d0d741c7026ebdae2a604dbbf944b660)]:
  - loopzero-sdk@0.3.0

## 0.1.0

### Minor Changes

- `PostgresMemory` searches vectors through a pgvector HNSW index instead of an exact scan. The index is built per embedding model and dimension when a store with that embedder opens, over `vector` up to 2,000 dimensions and `halfvec` up to 4,000; a larger dimension keeps the exact scan. Migration 2 of the memory vector family records the indexes in `memory_vector_indexes`. With pgvector 0.8 or newer a recall narrowed to one user keeps scanning until it fills its limit. New options: `vectorIndex: "exact"` turns the index off, and `efSearch` (default 100) sets the candidate list per search. `status()` reports `vectorIndex` as `"hnsw"`, `"exact"` or `"none"`. The tenant filter of every memory query is now written as `=` or `IS NULL` instead of `IS NOT DISTINCT FROM`, because the planner had no estimate for the latter and scanned every fact of a large scope instead of using the index.

- Add `PostgresMemoryIndexStore`, which keeps the SDK's memory index (`memory_search`, `Memory.openIndex`) in PostgreSQL instead of the SQLite file under the memory root. Pass it as `memory.index.store` or as `store` to `Memory.openIndex`, and no `.index/memory.sqlite` is created. Search returns what the SQLite index returns for the same files: keyword relevance is BM25 with the constants of SQLite FTS5, over tokens cut as FTS5 cuts them, and vectors are compared by L2 distance as sqlite-vec does. With an embedding, the store creates the `vector` extension and an HNSW index per embedding dimension (`vectorIndex: "exact"` turns it off, `efSearch` sets the candidate list). Each memory root keeps its own rows. Two new migration families, `memory_index` and `memory_index_vectors`, hold the tables; the index is derived from the markdown files and is not part of a backup.

- New package `loopzero-storage-postgres` with `PostgresSessionStore`, a `SessionStore` that keeps session records in PostgreSQL. Pass it as `local.sessionStore`. It passes the same conformance suite as `SqliteSessionStore` and returns each record exactly as it was appended. Versioned migrations run on first use under an advisory lock. A schema from a newer release is refused with `PostgresSchemaTooNewError`, and a hand-edited one with `PostgresSchemaDriftError`. The store also implements the single-writer lease as a PostgreSQL advisory lock, which the server drops if the holder's connection dies.

- Keep memory, usage records and tasks in PostgreSQL too, with backup, restore and import from the local stores.
  
  - `PostgresMemory` (and the `postgresMemory()` plugin) is a `MemoryAdapter` with full-text recall, and vector or hybrid recall through pgvector when given an embedder.
  - `PostgresUsageStore` implements the SDK's `local.usageStore`, with `list` and `summarize` per agent and period.
  - `PostgresTaskStore` backs the task registry through `Task.configure({ customStore })`.
  - `backupPostgresStore` and `restorePostgresStore` copy every family of a schema to a file and back.
  - `importSqliteSessions` copies a `SqliteSessionStore` file into `PostgresSessionStore`, and `importMarkdownMemory` copies the SDK's markdown memory into `PostgresMemory`.
  - Each family keeps its own migration ledger, so a sessions-only database never needs pgvector.

### Patch Changes

- Updated dependencies [`286343f`, [`603e425`](https://github.com/getloopscale/loopzero-sdk/commit/603e425086564ec3fe3927891c43a9ed76211b47), `286343f`, [`09726aa`](https://github.com/getloopscale/loopzero-sdk/commit/09726aa6fc3733c074a728e4edb54cde85b62ee9), `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, [`a4cbd73`](https://github.com/getloopscale/loopzero-sdk/commit/a4cbd73c6aab8f40735be6ab216491f42c9c7de7), `286343f`, [`3407fd6`](https://github.com/getloopscale/loopzero-sdk/commit/3407fd638347e1d05cb59a7e023c4b4b55a6358a), `286343f`, `286343f`, `286343f`]:
  - loopzero-sdk@0.2.0

## [Unreleased]

### Added

- `PostgresMemory` and the `postgresMemory()` plugin keep an agent's long-term memory in PostgreSQL, with full-text recall and, given an embedder, vector and hybrid recall through pgvector. `PostgresExtensionUnavailableError` reports a missing `vector` extension.
- `PostgresUsageStore` stores one usage record per run through the SDK's `local.usageStore`, with `list` and `summarize` per agent and period.
- `PostgresTaskStore` backs the task registry through `Task.configure({ customStore })`.
- `backupPostgresStore` and `restorePostgresStore` copy every storage family of a schema to a JSON-lines file and back, refusing a non-empty target (`PostgresTargetNotEmptyError`) or a damaged file (`PostgresBackupFormatError`).
- `importSqliteSessions` copies a `SqliteSessionStore` file into `PostgresSessionStore`, and `importMarkdownMemory` copies the SDK's markdown memory into `PostgresMemory`.
- `PostgresSessionStore` keeps agent sessions in PostgreSQL (`local.sessionStore`), with versioned migrations, `PostgresSchemaTooNewError` on a newer schema, `PostgresSchemaDriftError` on a renamed migration, and a single-writer lease on an advisory lock.
