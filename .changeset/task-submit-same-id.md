---
"loopzero-sdk": patch
---

Concurrent `Task.submit` calls with the same `id` in one process now share a handle and run the work only once. Previously, a second insert could overwrite a finished task and repeat its side effects ([#172](https://github.com/getloopscale/loopzero-sdk/issues/172)).
