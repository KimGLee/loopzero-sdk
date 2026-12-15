---
"loopzero-rag": minor
"loopzero-sdk": minor
"loopzero-storage-postgres": minor
---

Retrieval for agents, in the new package `loopzero-rag` ([#46](https://github.com/getloopscale/loopzero-sdk/issues/46)). `chunk` splits text, markdown at its headings and source code between declarations. `VectorStore`, a contract in `loopzero-sdk`, has stores in memory, on LanceDB (`loopzero-rag/lancedb`) and on pgvector (`PostgresVectorStore` in `loopzero-storage-postgres`), all with metadata filters. `rerank` reorders matches with your scorer, `extractMetadata` and `modelExtractor` describe passages, and `PassageGraph` reaches passages that look nothing like the question through the ones that do.
