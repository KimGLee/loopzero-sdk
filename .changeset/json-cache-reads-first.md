---
"loopzero-sdk-cache": patch
---

`Cache.semantic` with the `json` backend reads its snapshot before it returns, so `clear()` right after opening forgets the entries on disk, and `stats()` and `evictExpired()` count them. A read finishing after `clear()` brought the entries back ([#65](https://github.com/getloopscale/loopzero-sdk/issues/65)).
