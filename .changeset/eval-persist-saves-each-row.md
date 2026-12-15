---
"loopzero-sdk": patch
---

`eval.run({ persist })` saves each row as it ends when `agent` is plain options too ([#49](https://github.com/getloopscale/loopzero-sdk/issues/49)). Those rows used to reach the file together, after the last one, so a run that crashed had nothing to resume from.
