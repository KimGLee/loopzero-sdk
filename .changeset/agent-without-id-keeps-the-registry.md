---
"loopzero-sdk": patch
---

`Agent.create()` without an `agentId` no longer erases the agents an earlier process registered in the same `cwd`. It now reads `.loopzero/agents/registry.json` before it writes the new entry, so `Agent.resume()` still finds the earlier agents ([#149](https://github.com/getloopscale/loopzero-sdk/issues/149)).
