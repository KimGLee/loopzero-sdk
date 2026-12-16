---
"loopzero-sdk": patch
---

`agent.context.snapshot()` no longer carries the text of the loaded files or absolute paths. `budget.usedTokens` is an estimated token count, and `path` is relative to the workspace and left out for a file outside it ([#96](https://github.com/getloopscale/loopzero-sdk/issues/96)).
