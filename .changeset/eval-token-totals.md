---
"loopzero-sdk": patch
---

Eval rows carry `tokensIn` and `tokensOut`, and `tokensInTotal` and `tokensOutTotal` add them up, retries included. Both totals were always 0 ([#59](https://github.com/getloopscale/loopzero-sdk/issues/59)).
