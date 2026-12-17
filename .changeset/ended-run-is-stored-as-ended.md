---
"loopzero-sdk": minor
---

A workflow run with `durability: "step"` that fails or is cancelled now leaves its stored snapshot as `"failed"` or `"cancelled"`, with the same `error` the returned run carries, so `listRuns()` and a later load see how the run ended. Before, the store kept the last `"running"` checkpoint and `listRuns()` reported the run as running for good. The snapshot stays resumable from its last completed step, `recover()` still leaves it alone, and a worker whose run another worker took writes nothing. `WorkflowSnapshot.status`, `WorkflowSnapshotListing.status` and `listRuns()` gain the two values, exported as `WorkflowSnapshotStatus`, and `WorkflowSnapshot` gains `error` ([#161](https://github.com/getloopscale/loopzero-sdk/issues/161)).
