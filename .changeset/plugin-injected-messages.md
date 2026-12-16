---
"loopzero-sdk": patch
---

Messages a plugin passes to `ctx.injectMessage` in `on_session_start` reach the model with that turn, ahead of the caller's message. They were stored and never sent ([#79](https://github.com/getloopscale/loopzero-sdk/issues/79)).
