---
"loopzero-sdk": patch
---

The Lance memory index is kept in the memory directory of the agent, so `userId` and `memory.directory` separate it like the facts. Facts already indexed in the shared `.loopzero/memory/lance` are not moved ([#106](https://github.com/getloopscale/loopzero-sdk/issues/106)).
