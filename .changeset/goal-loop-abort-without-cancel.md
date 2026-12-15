---
"loopzero-sdk": patch
---

Aborting a goal over a custom agent pauses the loop instead of throwing `run.cancel is not a function` outside of it. `GoalLoopAgent` declares the optional `cancel` that the loop calls ([#54](https://github.com/getloopscale/loopzero-sdk/issues/54)).
