---
"loopzero-sdk": patch
---

An `error` event in an Anthropic Messages stream, sent after the response headers, now fails the request with the typed error its `error.type` stands for (`authentication_error` becomes `AuthenticationError`, `rate_limit_error` becomes `RateLimitError`, `overloaded_error` a retryable `NetworkError`), and the error message carries the provider's own words. Before, the event was skipped and the request failed as a truncated stream.
