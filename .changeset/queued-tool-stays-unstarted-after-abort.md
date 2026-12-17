---
"loopzero-sdk": patch
---

A tool call that is still waiting for a dispatch slot, or for its pre-tool hooks, when the run is aborted no longer starts. It gets the aborted result an in-flight call gets and no `postToolUse` hook. Before, the queued tool ran its side effect and only its result said "aborted" ([#158](https://github.com/getloopscale/loopzero-sdk/issues/158)).
