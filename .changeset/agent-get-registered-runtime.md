---
"loopzero-sdk": patch
---

`Agent.get` and `Agent.list` report a local agent created with a custom `agentId` as local, with its `cwd`. An id without the `agent-` prefix was reported as cloud ([#64](https://github.com/getloopscale/loopzero-sdk/issues/64)).
