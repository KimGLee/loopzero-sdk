---
"loopzero-sdk": minor
"loopzero-storage-postgres": minor
---

Workflows can keep their snapshots in a store the application owns: `persistence: { backend: "store", store }`, with `WorkflowSnapshotStore`, `WorkflowSnapshotListing` and `WorkflowHistoryEntry` now public in `loopzero-sdk/workflow`. `Workflow.create()` refuses `backend: "store"` without a store. `loopzero-storage-postgres` adds `PostgresWorkflowSnapshotStore`, so a run suspended in one process resumes in another that opens the same schema; its tables are included in backups (#29).
