---
"loopzero-sdk": patch
---

`generateImage` rejects with the SDK's error classes, so `instanceof LoopZeroAgentError` catches every failure. A missing key throws `AuthenticationError` with code `image_missing_api_key`, a 429 throws a retryable `RateLimitError` whose `metadata.retryAfter` comes from the `retry-after` header, other statuses map like any OpenAI-compatible provider, and a response without image data throws `NetworkError` with code `image_no_data`. All of them were a plain `Error` before ([#134](https://github.com/getloopscale/loopzero-sdk/issues/134)).
