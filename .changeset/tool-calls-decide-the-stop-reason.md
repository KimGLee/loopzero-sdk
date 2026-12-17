---
"loopzero-sdk": patch
---

An OpenAI-compatible turn that carries native tool calls is a `tool_use` turn even when the server labels it `finish_reason: "stop"`, so the agent runs the tools. Before, the calls were dropped and the run ended `finished` without running any of them. A cut-off turn (`length`) stays `max_tokens` ([#159](https://github.com/getloopscale/loopzero-sdk/issues/159)).
