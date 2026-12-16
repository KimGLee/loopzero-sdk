---
"loopzero-sdk": patch
---

The `AgentRunError` that `Agent.prompt` throws with `throwOnError` carries the provider's metadata, so `provider`, `requestId`, `retryAfterMs` and `providerError` are set. `ErrorMetadata` gains `requestId`, read from the `x-request-id` or `request-id` header. All four were undefined ([#95](https://github.com/getloopscale/loopzero-sdk/issues/95)).
