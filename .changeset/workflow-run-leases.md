---
"loopzero-sdk": minor
"loopzero-storage-postgres": minor
---

A workflow run with `durability: "step"` can be taken over by another worker after a deploy or a crash ([#39](https://github.com/getloopscale/loopzero-sdk/issues/39)). `workflow.recover()` continues the runs whose worker died, from the step after the last checkpoint, and leaves failed and cancelled runs alone. On a store with leases (`backend: "memory"` and `PostgresWorkflowSnapshotStore`, which adds the `workflow_leases` table in schema version 2) one worker at a time holds a run, for `persistence.leaseMs` renewed while it goes on, and a write from a worker that lost the run is refused: that run ends as `failed` with `WorkflowLeaseLostError`. `WorkflowSnapshotStore.leases` is optional, so a store you wrote keeps working with the per-process lock.

With `durability: "step"`, on every backend, a run is now stored before its first step, so its input has to be JSON, and `listRuns()` reports it with `currentStepId: ""` until that step completes. Resuming a suspended run keeps its snapshot until the next checkpoint instead of deleting it first.
