---
"loopzero-sdk": patch
---

`subscribe()` with `headers` now sends them. In `"auto"` mode it picks SSE when headers are set, since a WebSocket connection cannot carry request headers, and an explicit `transport: "ws"` with headers throws `SubscriptionError` with code `ws_headers_unsupported` before connecting. Auto mode used to pick WebSocket and drop the headers without a word, so an `Authorization` header never reached the server ([#155](https://github.com/getloopscale/loopzero-sdk/issues/155)).
