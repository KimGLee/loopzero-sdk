---
"loopzero-sdk": patch
---

Concurrent `Task.submit` calls with the same `id` in one process now run the work once and return the same queued handle, as the idempotency contract promises. Both calls used to read the store before either inserted, so both inserted and both ran their work. Submissions of one id from separate processes sharing a store are not covered by this fix, because `TaskStore.insert` replaces an existing handle ([#172](https://github.com/getloopscale/loopzero-sdk/issues/172)).
