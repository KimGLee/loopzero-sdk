---
"loopzero-sdk": patch
---

`usePersonality(name, { reset: true })` also discards the conversation for later processes. `Agent.resume` used to send the discarded messages to the model again. The older records stay in the transcript file, before a boundary that every reader starts from ([#112](https://github.com/getloopscale/loopzero-sdk/issues/112)).
