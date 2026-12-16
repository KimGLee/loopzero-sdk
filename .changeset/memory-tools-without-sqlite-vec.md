---
"loopzero-sdk": patch
---

Memory with an embedding provider no longer loses `memory_search` and `memory_get` when the optional `sqlite-vec` extension is missing. The index opens without vectors, `memory_search` ranks by keyword, and a diagnostic that reaches stderr when no sink is installed says why, once per process ([#147](https://github.com/getloopscale/loopzero-sdk/issues/147)).
