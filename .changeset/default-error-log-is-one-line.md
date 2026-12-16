---
"loopzero-skills-registry": patch
---

The registry handler's default `onError` writes one stderr line per failure, the error name and message without the stack trace, as its documentation says ([#131](https://github.com/getloopscale/loopzero-sdk/issues/131)).
