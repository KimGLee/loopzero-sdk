---
"loopzero-sdk": patch
---

Steps inside `parallel`, `branch`, `foreach` and `dowhile` get their own `workflow.step.<id>` span with status and attempts. Only top-level steps had one ([#81](https://github.com/getloopscale/loopzero-sdk/issues/81)).
