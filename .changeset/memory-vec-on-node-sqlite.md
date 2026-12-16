---
"loopzero-sdk": patch
---

Memory with embeddings works on the built-in `node:sqlite` driver: the database opens with extension loading allowed, so `sqlite-vec` loads and `memory_search` and `memory_get` are registered. Without `better-sqlite3`, both tools were silently left out ([#72](https://github.com/getloopscale/loopzero-sdk/issues/72)).
