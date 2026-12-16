---
"loopzero-sdk": patch
---

`Agent.create` accepts a provider plugin with `authType: "none"` without a caller key. The key check ran before the plugin's profile was registered and refused it with `missing_api_key` ([#83](https://github.com/getloopscale/loopzero-sdk/issues/83)).
