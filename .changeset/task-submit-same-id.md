---
"loopzero-sdk": patch
---

Keep `Task.submit` idempotent when a custom store submits the same ID during its initial lookup. Previously, both calls could run their work and overwrite the first result ([#172](https://github.com/getloopscale/loopzero-sdk/issues/172)).
