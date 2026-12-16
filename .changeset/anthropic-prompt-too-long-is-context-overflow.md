---
"loopzero-sdk": patch
---

An Anthropic 400 that says `prompt is too long: N tokens > M maximum` now maps to `ConfigurationError` with code `anthropic_context_too_long`, so `isContextOverflowError()` returns `true` for it. The classifier required the word "context", which this message does not contain, and reported `invalid_request` ([#140](https://github.com/getloopscale/loopzero-sdk/issues/140)).
