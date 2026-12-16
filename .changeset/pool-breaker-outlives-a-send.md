---
"loopzero-sdk": patch
---

The circuit breaker of a key pool counts failures across sends, for each provider, endpoint and set of keys. Every send started a new count, so it never opened ([#114](https://github.com/getloopscale/loopzero-sdk/issues/114)).
