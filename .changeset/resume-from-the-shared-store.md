---
"loopzero-sdk": patch
---

`Agent.resume` brings an agent back on a fresh host from `local.sessionStore` when the store holds the conversation and the options name a model. It threw `UnknownAgentError` because it looked only at the registry of the process and the one on disk ([#84](https://github.com/getloopscale/loopzero-sdk/issues/84)).
