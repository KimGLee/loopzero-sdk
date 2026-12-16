---
"loopzero-sdk": patch
---

`Agent.getOrCreate` and `Agent.resume` refuse a malformed API key for an existing agent with `malformed_api_key`, as for a new one. The error used to come from the first send ([#99](https://github.com/getloopscale/loopzero-sdk/issues/99)).
