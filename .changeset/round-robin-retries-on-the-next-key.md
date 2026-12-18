---
"loopzero-sdk": patch
---

When a key in a `round_robin` pool is rejected with HTTP 401, 403, 402 or a repeated 429, the retry now goes to the next key in the pool. The pool picked that key while it put the rejected one on cooldown, and the client then picked again, so the retry skipped one healthy key and counted it as used ([#175](https://github.com/getloopscale/loopzero-sdk/issues/175)).
