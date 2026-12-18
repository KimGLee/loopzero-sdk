---
"loopzero-sdk": minor
"loopzero-storage-postgres": minor
---

`Task.submit` with one id from two processes sharing a task store now runs the work once. `TaskStore` gains the optional `insertIfAbsent(handle)`, which stores the handle only when the id is free, as one atomic step, and returns `{ inserted, handle }` with the handle the store holds. `InMemoryTaskStore`, `JsonFileTaskStore` (an exclusive file create) and `PostgresTaskStore` (`INSERT ... ON CONFLICT DO NOTHING`) implement it, and `Task.submit` uses it when the store has it. A custom store without it keeps the older behavior: one submit per id in each process. `JsonFileTaskStore.insertIfAbsent` throws the new `TaskStoreUnreadableError` when the task's file exists but does not parse, instead of replacing it ([#177](https://github.com/getloopscale/loopzero-sdk/issues/177)).
