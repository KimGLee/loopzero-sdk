---
"loopzero-sdk": patch
---

A send whose `signal` the caller aborts while the model is still streaming now ends with status `cancelled`. It ended as `error` with no error code, so `loopzero-acp` answered `session/cancel` with JSON-RPC error -32603 instead of `{ stopReason: "cancelled" }`, and `agent.generate()` reported `upstream_run_failed` instead of `run_cancelled` ([#138](https://github.com/getloopscale/loopzero-sdk/issues/138)).
