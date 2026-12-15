---
"loopzero-sdk": minor
---

A processor of `inputProcessors` can have `processRequest`, which reads and replaces the messages of each model call, adds a system block with its own cache mark, and can call a model through the run's provider ([#45](https://github.com/getloopscale/loopzero-sdk/issues/45)). The stored transcript is not changed.
