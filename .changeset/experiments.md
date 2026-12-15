---
"loopzero-sdk": minor
"loopzero-storage-postgres": minor
---

Datasets have versions and experiments can continue in another process ([#49](https://github.com/getloopscale/loopzero-sdk/issues/49)). `saveDataset` keeps each version of a dataset, and `runExperiment` in `loopzero-sdk/eval` records the version it ran on, the version of each scorer and every row as it ends; the same `id` runs only what is missing. `FileEvalStore` and `InMemoryEvalStore` ship with the SDK, and `loopzero-storage-postgres` adds `PostgresEvalStore`, which its backups include. `EvalRun.scoreFailures` lists the scorers that threw.
