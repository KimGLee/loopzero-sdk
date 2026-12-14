---
"loopzero-sdk": minor
---

`Eval.create` takes `itemTimeoutMs`, which cancels a row's run past the limit and records `error: "item timed out after <ms>ms"`, and `maxRetries` (0 to 10), which sends a row that errored or timed out again before recording it. `Scorers` adds four tool-call checks that need no expected value: `maxToolCalls(n)`, `noToolErrors()`, `didNotCall(name)` and `didCall(name)`. A run without the new options behaves as before (#31).
