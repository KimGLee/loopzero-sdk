---
"loopzero-sdk": patch
---

A failed agent step in a `Workflow` or a `Squad` keeps the provider's error message in `StepResult.error`. It read `[object Object]` ([#85](https://github.com/getloopscale/loopzero-sdk/issues/85)).
