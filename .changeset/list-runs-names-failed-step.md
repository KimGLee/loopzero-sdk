---
"loopzero-sdk": minor
"loopzero-storage-postgres": minor
---

`Workflow.listRuns()` names where a failed run broke. Each entry of a failed run carries `failedStepId`, the step whose failure ended it, and `error` (`{ name, message }`), so a dashboard no longer loads every snapshot to show them. A resume that completes the step drops `failedStepId`. `WorkflowSnapshot` gains the optional `failedStepId`, and `WorkflowSnapshotListing` gains `failedStepId` and `error`; a custom snapshot store copies both into its listing, as the built-in store and `loopzero-storage-postgres` now do ([#165](https://github.com/getloopscale/loopzero-sdk/issues/165)).
