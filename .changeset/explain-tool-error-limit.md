---
"loopzero-sdk": patch
---

When consecutive tool errors stop a run, `run.wait()` now returns an error with code `consecutive_tool_error_limit` and the number of failed rounds. With `throwOnError` enabled, it rejects with the typed cause.
