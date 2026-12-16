---
"loopzero-sdk": patch
---

`Eval` records a failed model request as an error row and does not score it. With `AgentOptions` as the agent, an empty answer was scored as if the model had replied ([#73](https://github.com/getloopscale/loopzero-sdk/issues/73)).
