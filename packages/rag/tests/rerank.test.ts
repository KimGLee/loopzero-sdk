import { expect, it } from "vitest";
import { rerank } from "../src/index.js";

const MATCHES = [
  { id: "a", text: "cats", score: 0.9 },
  { id: "b", text: "dogs", score: 0.8 },
  { id: "c", text: "cows", score: 0.7 },
];

it("orders by the scorer and keeps the score of the search", async () => {
  const scorer = async (query: string, texts: readonly string[]) =>
    texts.map((text) => (text === query ? 1 : 0));

  const ranked = await rerank(MATCHES, "dogs", { scorer, limit: 2 });

  expect(ranked.map(({ id }) => id)).toEqual(["b", "a"]);
  expect(ranked[0]).toMatchObject({ score: 1, searchScore: 0.8 });
});

it("does not call the scorer for no matches", async () => {
  const scorer = async () => Promise.reject(new Error("called"));

  expect(await rerank([], "dogs", { scorer })).toEqual([]);
});

it("refuses scores that do not match the texts", async () => {
  await expect(rerank(MATCHES, "dogs", { scorer: async () => [1] })).rejects.toMatchObject({
    code: "invalid_rerank_scores",
  });
});
