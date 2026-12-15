---
"loopzero-sdk-memory": minor
---

New entry `loopzero-sdk-memory/observational`: `createObservationalMemory` replaces the older messages of a long conversation with dated observations, condenses them when they grow, and gives the agent a `recall` tool that pages through the originals ([#45](https://github.com/getloopscale/loopzero-sdk/issues/45)). It needs the `loopzero-sdk` release that has `Processor.processRequest`.
