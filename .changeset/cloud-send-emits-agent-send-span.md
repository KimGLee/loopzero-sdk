---
"loopzero-sdk": patch
---

A cloud agent with telemetry enabled now emits an `agent.send` span for each send, as a local agent does. The span ends when the run resolves, with the run status in `run.status`, or with the error when the run could not be created ([#142](https://github.com/getloopscale/loopzero-sdk/issues/142)).
