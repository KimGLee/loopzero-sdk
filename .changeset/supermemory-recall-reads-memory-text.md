---
"loopzero-memory-supermemory": patch
---

`recall()` returns the stored text again. It read `memory` as an object and `score` from the result, while `search.memories` returns the text as the string `memory` (or `chunk` for a document chunk) and the relevance as `similarity`, so every fact came back with empty `content` and no `score`. A result with neither text now throws `MemoryAdapterError` instead of returning an empty fact. Facts no longer carry `createdAt`, which this endpoint does not return ([#153](https://github.com/getloopscale/loopzero-sdk/issues/153)).
