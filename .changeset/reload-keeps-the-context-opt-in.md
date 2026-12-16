---
"loopzero-sdk": patch
---

`agent.reload()` and a send with `contextPaths` load no project file for an agent that did not opt in with `settingSources: ["project"]` or `context.manager: "file"` ([#94](https://github.com/getloopscale/loopzero-sdk/issues/94)).
