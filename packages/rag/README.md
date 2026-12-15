# loopzero-rag

Retrieval for [`loopzero-sdk`](../sdk) agents: split documents and source code into passages, store
and search them by meaning, reorder what comes back, and walk a graph of them. You bring the
embedding model.

## Install

```bash
pnpm add loopzero-rag loopzero-sdk zod
```

## Use

```ts
import { chunk, createInMemoryVectorStore, rerank } from "loopzero-rag";
import { embed } from "./embed.js"; // (texts: string[]) => Promise<number[][]>

const store = createInMemoryVectorStore();

const chunks = chunk(await readFile("guide.md", "utf8"), { strategy: "markdown" });
const vectors = await embed(chunks.map(({ text }) => text));
await store.upsert(
  "docs",
  chunks.map(({ text, start }, n) => ({
    id: `guide.md#${start}`,
    vector: vectors[n],
    text,
    metadata: { file: "guide.md" },
  })),
);

const question = "How do I install it?";
const [vector] = await embed([question]);
const matches = await store.query("docs", { vector, limit: 20, filter: { file: "guide.md" } });
const best = await rerank(matches, question, { scorer, limit: 5 });
```

## Chunks

`chunk(document, { strategy, maxChars, overlap })` returns passages of at most `maxChars` characters
(1,000 by default), each with the `start` and `end` it has in the document.

| Strategy | Cuts at |
|---|---|
| `recursive` (default) | paragraphs, then lines, then sentences, then words |
| `markdown` | headings first. Each chunk has the `headings` it is under |
| `code` | top-level declarations first. Comments and decorators stay with the one below them |

`code` reads the layout and has no parser, so it takes any language whose top-level declarations
start at the margin. Inside a declaration that is too long it cuts at blank lines, then at lines.

## Stores

A `VectorStore` has `upsert`, `query`, `delete` and `deleteIndex`. Scores are cosine similarity. A
`filter` matches every key it has, and a list matches any of its values.

| Store | From | For |
|---|---|---|
| `createInMemoryVectorStore()` | `loopzero-rag` | tests and small collections |
| `createLanceVectorStore({ uri })` | `loopzero-rag/lancedb`, with `@lancedb/lancedb` installed | a directory on disk |
| `new PostgresVectorStore({ connectionString })` | `loopzero-storage-postgres` | PostgreSQL with pgvector |

The first vector of an index sets its dimension. LanceDB index names may have letters, digits, `_`,
`.` and `-`.

## Rerank

`rerank(matches, query, { scorer, limit })` puts matches in the order of a `scorer`, an async
function from the query and the texts to one number each. Call a reranking endpoint in it, or a
model. Each match keeps the score of the search as `searchScore`.

## Metadata

`extractMetadata(chunks, extractors)` adds what each extractor finds to the `metadata` of the chunk.
`modelExtractor` asks a model for the fields you name:

```ts
import { extractMetadata, modelExtractor } from "loopzero-rag";

const described = await extractMetadata(chunks, [
  modelExtractor({
    model: "claude-haiku-5-5",
    local: { cwd: process.cwd() },
    fields: { product: "The product it is about, in lower case." },
  }),
]);
```

It makes one call per chunk, four at a time unless you pass `concurrency`.

## A graph of passages

Some answers are in a passage that looks nothing like the question. `PassageGraph` ties each passage
to the ones most like it and walks from the closest ones outward (personalized PageRank):

```ts
import { PassageGraph } from "loopzero-rag";

const graph = PassageGraph.from(records, { minSimilarity: 0.7 });
const matches = graph.query({ vector, limit: 5 });

await writeFile("graph.json", graph.serialize());
const restored = PassageGraph.deserialize(await readFile("graph.json", "utf8"));
```

A lower `focus` (0.3 by default) reaches further from the question. Building compares every pair of
passages, so build it once and save it. The graph is kept in memory.
