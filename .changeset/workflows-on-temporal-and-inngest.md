---
"loopzero-sdk": minor
"loopzero-workflow-temporal": minor
"loopzero-workflow-inngest": minor
---

A workflow runs on Temporal and on Inngest with the runs the default engine returns, suspend and resume included ([#40](https://github.com/getloopscale/loopzero-sdk/issues/40)). `loopzero-workflow-temporal` and `loopzero-workflow-inngest` are new packages; each takes a committed workflow and gives back `run` and `resume`. Both are built on `startWorkflowCursor` and `advanceWorkflow`, new in `loopzero-sdk/workflow`, which run one top-level step at a time and return a JSON cursor, for any other engine that keeps the run itself.
