---
"loopzero-sdk-handoff": patch
---

A transfer back to the agent that started a handoff chain is now refused with `HandoffPairLoopError` even when that agent's `parentAgentId` differs from its `agentId`. The pair guard used to compare the receiver's `agentId` only against the `parentAgentId` name, so the return hop was let through, the receiver waited on a send queued behind the original run, and neither run ever finished ([#168](https://github.com/getloopscale/loopzero-sdk/issues/168)).
