---
"loopzero-sdk": minor
---

`loopzero-sdk/subscription/server` publishes `scanSubscriptions` and `mountSubscriptions`, experimental. `mountSubscriptions` takes a scanned manifest, descriptors by name, or both, and returns the Server-Sent Events `request` handler and the WebSocket `upgrade` handler for a Node `http.Server`. The changelog had announced both while they were internal ([#86](https://github.com/getloopscale/loopzero-sdk/issues/86)).
