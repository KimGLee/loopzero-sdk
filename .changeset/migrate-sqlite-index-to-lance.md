---
"loopzero-sdk": minor
---

`migrateSqliteToLance` migrates an index the SDK wrote. It failed on the first query, and the vectors it wrote could not be opened by any embedding provider. Pass `embedding`, the one you open the Lance index with; without it the call rejects with `lance_requires_embedding` before it writes anything ([#80](https://github.com/getloopscale/loopzero-sdk/issues/80)).
