---
"loopzero-sdk": minor
---

Add `SendOptions.currentTime` (also accepted in `sendDefaults`): each LLM request of the run carries a `<current-time>` block with the time at minute, hour or day precision in one or more IANA time zones. On Anthropic models the block follows the cached system prompt, so it does not invalidate the cache. An unknown time zone or precision fails with `ConfigurationError` code `invalid_current_time` (#27).
