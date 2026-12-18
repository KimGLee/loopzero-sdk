---
"loopzero-sdk": patch
---

A run stopped by three consecutive rounds of failed tool calls now sets `RunResult.error`, with code `tool_runtime_error`, a message that quotes the last failure and an `AgentRunError` as its `cause`. Before, the run ended with status `error` and no error detail, and an agent created with `throwOnError` resolved `run.wait()` instead of rejecting ([#176](https://github.com/getloopscale/loopzero-sdk/issues/176)).
