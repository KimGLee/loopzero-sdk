/** What every `VectorStore` does. Each implementation runs it against its real engine. */
import type { VectorRecord, VectorStore } from "loopzero-sdk";
import { describe, expect, it } from "vitest";

const CITIES: VectorRecord[] = [
  { id: "a", vector: [1, 0, 0], text: "alpha", metadata: { lang: "en", year: 2024 } },
  { id: "b", vector: [0.9, 0.1, 0], text: "beta", metadata: { lang: "pt", year: 2025 } },
  { id: "c", vector: [0, 1, 0], text: "gamma", metadata: { lang: "pt", draft: true } },
  { id: "d", vector: [-1, 0, 0], text: "delta" },
];
const NORTH = { vector: [2, 0, 0] };

export function describeVectorStore(name: string, open: () => Promise<VectorStore>): void {
  describe(`${name} as a vector store`, () => {
    const filled = async (): Promise<VectorStore> => {
      const store = await open();
      await store.upsert("docs", CITIES);
      return store;
    };
    const ids = (matches: { id: string }[]) => matches.map(({ id }) => id);

    it("gives the closest first, with cosine scores", async () => {
      const matches = await (await filled()).query("docs", NORTH);

      expect(ids(matches)).toEqual(["a", "b", "c", "d"]);
      expect(matches[0]).toMatchObject({ text: "alpha", metadata: { lang: "en", year: 2024 } });
      expect(matches[0]?.score).toBeCloseTo(1, 5);
      expect(matches[2]?.score).toBeCloseTo(0, 5);
      expect(matches[3]).toMatchObject({ metadata: {} });
      expect(matches[3]?.score).toBeCloseTo(-1, 5);
    });

    it("stops at the limit", async () => {
      expect(ids(await (await filled()).query("docs", { ...NORTH, limit: 2 }))).toEqual(["a", "b"]);
    });

    it.each([
      ["a text value", { lang: "pt" }, ["b", "c"]],
      ["a number", { year: 2024 }, ["a"]],
      ["a boolean", { draft: true }, ["c"]],
      ["any value of a list", { year: [2024, 2025] }, ["a", "b"]],
      ["every key", { lang: "pt", year: 2025 }, ["b"]],
      ["an empty list", { lang: [] }, []],
      ["a value of another type", { year: "2024" }, []],
      ["a value with a quote", { lang: "it's" }, []],
    ])("filters by %s", async (_case, filter, expected) => {
      expect(ids(await (await filled()).query("docs", { ...NORTH, filter }))).toEqual(expected);
    });

    it("replaces a record with the same id", async () => {
      const store = await filled();
      await store.upsert("docs", [{ id: "d", vector: [1, 0, 0.01], text: "moved" }]);

      const matches = await store.query("docs", NORTH);

      expect(matches).toHaveLength(4);
      expect(matches.find(({ id }) => id === "d")?.text).toBe("moved");
    });

    it("keeps the last of two records with one id", async () => {
      const store = await open();
      await store.upsert("docs", [
        { id: "x", vector: [1, 0], text: "first" },
        { id: "x", vector: [1, 0], text: "second" },
      ]);

      expect((await store.query("docs", { vector: [1, 0] })).map(({ text }) => text)).toEqual([
        "second",
      ]);
    });

    it("refuses a vector of another length, and writes nothing", async () => {
      const store = await filled();
      const mixed = [
        { id: "e", vector: [1, 0, 0], text: "fits" },
        { id: "f", vector: [1, 0], text: "short" },
      ];

      await expect(store.upsert("docs", mixed)).rejects.toMatchObject({
        code: "vector_dimension_mismatch",
      });
      await expect(store.query("docs", { vector: [1] })).rejects.toMatchObject({
        code: "vector_dimension_mismatch",
      });
      expect(await store.query("docs", NORTH)).toHaveLength(4);
    });

    it("deletes records by id, quotes and unknown ids included", async () => {
      const store = await filled();
      await store.upsert("docs", [{ id: "o'hara", vector: [0, 0, 1], text: "quoted" }]);

      await store.delete("docs", ["a", "o'hara", "nobody"]);

      expect(ids(await store.query("docs", NORTH))).toEqual(["b", "c", "d"]);
    });

    it("deletes one index and leaves the others", async () => {
      const store = await filled();
      await store.upsert("notes", [{ id: "n", vector: [1, 0], text: "note" }]);

      await store.deleteIndex("docs");
      await store.deleteIndex("docs");

      expect(await store.query("docs", NORTH)).toEqual([]);
      expect(ids(await store.query("notes", { vector: [1, 0] }))).toEqual(["n"]);
    });

    it("takes another dimension for an index that was deleted", async () => {
      const store = await filled();
      await store.deleteIndex("docs");
      await store.upsert("docs", [{ id: "z", vector: [1, 0], text: "two" }]);

      expect(ids(await store.query("docs", { vector: [1, 0] }))).toEqual(["z"]);
    });
  });
}
