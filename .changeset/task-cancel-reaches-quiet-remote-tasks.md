---
"loopzero-sdk": minor
"loopzero-storage-postgres": minor
---

A cancel from another process now stops a running task that never calls `ctx.emit`. `TaskStore` gains an optional `subscribeCancelRequests(listener, onError)`, and the task registry subscribes to it while it owns a task, so the owner aborts the task's signal as soon as the store reports `cancelRequested`. Before, the owner read the flag only when the task started and on each `ctx.emit`, so a quiet task ran to the end. `InMemoryTaskStore` reports from `update`, `JsonFileTaskStore` watches its directory with `fs.watch`, and `PostgresTaskStore` sends `pg_notify` in the transaction that sets the flag and holds one pooled connection per subscription for `LISTEN`. A failed watch reaches the registry's diagnostics as `TaskCancelWatchError` (or `PostgresStorageError` with operation `listenTask`), and the Postgres subscription reconnects with a backoff. A custom store without the method compiles and behaves as before ([#136](https://github.com/getloopscale/loopzero-sdk/issues/136)).

Behavior change: `Task.cancel` on a task that another process runs now returns `{ cancelled: false, alreadyTerminal: false, requested: true }`. It used to return `cancelled: true` although the task was still running; check `requested` to tell that case apart ([#136](https://github.com/getloopscale/loopzero-sdk/issues/136)).
