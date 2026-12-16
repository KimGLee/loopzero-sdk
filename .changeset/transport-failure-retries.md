---
"loopzero-sdk": patch
---

A refused connection to Bedrock, Vertex Anthropic or the Responses API is a `NetworkError` with code `transport_failure`, so `isTransientError` says so and the request is retried. It was an `UnknownAgentError` without a code ([#87](https://github.com/getloopscale/loopzero-sdk/issues/87)).
