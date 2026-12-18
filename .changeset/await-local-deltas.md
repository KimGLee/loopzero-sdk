---
"loopzero-sdk": patch
---

Local runs now wait for asynchronous `onDelta` callbacks before delivering the next delta or completing normally. Callback rejections follow the same error handling as synchronous failures.
