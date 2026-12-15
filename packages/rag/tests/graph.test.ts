import type { VectorRecord } from "loopzero-sdk";
import { describe, expect, it } from "vitest";
import { PassageGraph } from "../src/index.js";

/** A chain a-b-c, where each is like the next and a is not like c, and d apart from all. */
const PASSAGES: VectorRecord[] = [
  { id: "a", vector: [1, 0, 0], text: "boiler", metadata: { wing: "north" } },
  { id: "b", vector: [1, 1, 0], text: "boiler pipe", metadata: { wing: "south" } },
  { id: "c", vector: [0, 1, 0], text: "pipe", metadata: { wing: "north" } },
  { id: "d", vector: [0, 0, 1], text: "garden" },
];
const BOILER = { vector: [1, 0, 0], seeds: 1 };
const ids = (matches: { id: string }[]) => matches.map(({ id }) => id);

describe("PassageGraph", () => {
  it("graph rag restores a serialized graph without recomputing edges", () => {
    const graph = PassageGraph.from(PASSAGES);
    const saved = JSON.parse(graph.serialize());
    // Computing the edges again would bring this one back.
    saved.edges = saved.edges.filter(([from]: number[]) => from !== 1);

    const restored = PassageGraph.deserialize(JSON.stringify(saved));

    expect(PassageGraph.deserialize(graph.serialize()).query(BOILER)).toEqual(graph.query(BOILER));
    expect(graph.size).toEqual({ passages: 4, edges: 2 });
    expect(restored.size).toEqual({ passages: 4, edges: 1 });
    expect(ids(restored.query(BOILER))).not.toContain("c");
  });

  it("reaches a passage unlike the question through one that is like both", () => {
    const matches = PassageGraph.from(PASSAGES).query(BOILER);

    expect(ids(matches).sort()).toEqual(["a", "b", "c"]);
    expect(matches.find(({ id }) => id === "c")?.similarity).toBe(0);
    expect(matches.reduce((sum, { score }) => sum + score, 0)).toBeCloseTo(1, 6);
  });

  it("stays with the closest passages when focus is 1", () => {
    expect(ids(PassageGraph.from(PASSAGES).query({ ...BOILER, focus: 1 }))).toEqual(["a"]);
  });

  it("filters what comes back and still walks through the rest", () => {
    const matches = PassageGraph.from(PASSAGES).query({ ...BOILER, filter: { wing: "north" } });

    expect(ids(matches)).toEqual(["a", "c"]);
  });

  it("keeps the strongest edges of each passage", () => {
    const alike = [0, 1, 2, 3].map((n) => ({ id: `${n}`, vector: [1, n / 10], text: "" }));

    expect(PassageGraph.from(alike, { maxNeighbors: 1 }).size.edges).toBe(3);
    expect(PassageGraph.from(alike).size.edges).toBe(6);
  });

  it("has nothing to say without passages, or about a question unlike them all", () => {
    expect(PassageGraph.from([]).query({ vector: [1] })).toEqual([]);
    expect(PassageGraph.from(PASSAGES).query({ vector: [-1, -1, -1] })).toEqual([]);
  });

  it("refuses a focus of 0, a similarity of 0 and an unknown version", () => {
    expect(() => PassageGraph.from(PASSAGES).query({ ...BOILER, focus: 0 })).toThrow("focus");
    expect(() => PassageGraph.from(PASSAGES, { minSimilarity: 0 })).toThrow("minSimilarity");
    expect(() => PassageGraph.deserialize('{"version":2}')).toThrow("cannot read version 2");
  });
});
