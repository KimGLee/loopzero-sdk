---
"loopzero-sdk": patch
---

A fallback provider receives the model id its own API expects: OpenAI gets `gpt-4o-mini` after OpenRouter took `openai/gpt-4o-mini`. Every fallback got the primary's id and refused it ([#74](https://github.com/getloopscale/loopzero-sdk/issues/74)).
