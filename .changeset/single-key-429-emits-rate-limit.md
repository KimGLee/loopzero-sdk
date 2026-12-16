---
"loopzero-sdk": patch
---

A run with a single provider key now emits a `rate_limit` run event before it retries an HTTP 429, as a run with a pool of keys already did. The event was wired only into the pool client, so `onRunEvent` saw nothing while a one-key run backed off ([#148](https://github.com/getloopscale/loopzero-sdk/issues/148)).
