---
"loopzero-sdk": patch
---

An `onViolation` that returns a rejected promise no longer ends the process. The failure goes to the diagnostics sink and the run continues ([#101](https://github.com/getloopscale/loopzero-sdk/issues/101)).
