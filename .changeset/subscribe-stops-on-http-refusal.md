---
"loopzero-sdk": patch
---

`subscribe()` stops at once when the server refuses the SSE request with a 4xx status other than 408, 425 or 429, and throws `SubscriptionError` with code `sse_http_error`. It used to reconnect through the whole backoff schedule first, sending a request the server had already refused as many as ten more times. A 5xx, 408, 425 or 429 answer is still retried ([#152](https://github.com/getloopscale/loopzero-sdk/issues/152)).
