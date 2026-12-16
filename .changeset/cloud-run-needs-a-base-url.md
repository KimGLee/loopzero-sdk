---
"loopzero-sdk": patch
---

A cloud agent with a real key and no `LOOPZERO_API_BASE_URL` fails with a `ConfigurationError` that names the variable. It used to return a simulated run and send nothing ([#61](https://github.com/getloopscale/loopzero-sdk/issues/61)).
