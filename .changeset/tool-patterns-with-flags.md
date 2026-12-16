---
"loopzero-sdk": patch
---

A permission rule whose `tool` is a pattern with the `g` or `y` flag gives the same verdict on every call. It used to miss some repeated calls, so a deny rule could be skipped ([#110](https://github.com/getloopscale/loopzero-sdk/issues/110)).
