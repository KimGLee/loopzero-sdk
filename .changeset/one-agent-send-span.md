---
"loopzero-sdk": patch
---

A local `agent.send` makes one `agent.send` span. The loop stamps the run, the model and the GenAI attributes on the span `LocalAgent.send` opened, in place of opening a second span with the same name, so a trace no longer counts each send twice ([#71](https://github.com/getloopscale/loopzero-sdk/issues/71)).
