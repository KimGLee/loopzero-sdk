---
"loopzero-sdk": patch
---

Concurrent `Agent.create` calls with the same `agentId`, including the ones `Agent.batch` makes when its options carry an `agentId` and `concurrency` is above 1, now behave like serial calls: the first creates the agent and the others reject with `ConfigurationError` code `agent_id_already_exists`. Before, every call passed the duplicate check before any of them registered, so each one ran its prompt and the later registrations replaced the earlier ones ([#169](https://github.com/getloopscale/loopzero-sdk/issues/169)).
