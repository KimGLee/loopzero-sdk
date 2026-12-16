---
"loopzero-sdk": patch
---

A Responses API stream that ends with neither `response.completed`, `response.incomplete` nor `[DONE]` now throws `NetworkError` with code `stream_truncated`, as the Chat Completions and Anthropic transports already do. It used to return the partial text as a finished answer, so no retry or fallback ran ([#150](https://github.com/getloopscale/loopzero-sdk/issues/150)).
