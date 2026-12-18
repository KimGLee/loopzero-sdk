---
"loopzero-sdk": patch
---

A local agent whose only key is `LOOPZERO_API_KEY` now sends that key to the provider. `Agent.create` accepted the variable, but each send built the provider credentials from `apiKey` alone, so the run failed with `build_inputs_failed` before any request was made ([#174](https://github.com/getloopscale/loopzero-sdk/issues/174)).
