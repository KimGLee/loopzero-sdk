---
"loopzero-sdk": patch
---

An OpenRouter or Anthropic key is no longer sent to another vendor. With an `sk-or-` key, `google/gemini-2.5-flash`, `deepseek/...` and every other vendor the SDK ships now go to OpenRouter with the model id intact, and `anthropic/...` is no longer refused at `Agent.create` ([#109](https://github.com/getloopscale/loopzero-sdk/issues/109)). An explicit `providers.routes`, a provider your app registers and a local server still win over the key ([#117](https://github.com/getloopscale/loopzero-sdk/issues/117)). Compaction follows the same rule: a plain `sk-` key stays with the provider the model names, where it used to go to OpenAI.
