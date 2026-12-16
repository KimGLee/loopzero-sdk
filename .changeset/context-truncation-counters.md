---
"loopzero-sdk": patch
---

The `context_files_truncated` and `context_files_total_truncated` counters are recorded on the global OpenTelemetry meter. They went to a hook nothing installed, so they never reached a meter ([#88](https://github.com/getloopscale/loopzero-sdk/issues/88)).
