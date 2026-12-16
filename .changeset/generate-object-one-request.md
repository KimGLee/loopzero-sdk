---
"loopzero-sdk": patch
---

`Agent.generateObject` and `agent.generate` stop once the output tool captures the object. A request carrying the tool's result went to the model and its reply was thrown away ([#77](https://github.com/getloopscale/loopzero-sdk/issues/77)).
