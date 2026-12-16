---
"loopzero-sdk": patch
---

`invalidateCache()` on a cloud agent does nothing, as documented. It threw a `TypeError` ([#69](https://github.com/getloopscale/loopzero-sdk/issues/69)).
