import "../../src/agent.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getAgentFacade,
  setAgentFacade,
} from "../../src/internal/runtime/registry/agent-factory-registry.js";
import { Scorers } from "../../src/scorers.js";
import type { ScoreContext } from "../../src/types/eval.js";

const original = getAgentFacade();
afterEach(() => setAgentFacade(original));

function script(...replies: unknown[]) {
  const prompt = vi.fn(async (_message: string) => {
    const next = replies.shift();
    return {
      status: "finished",
      result: typeof next === "string" ? next : JSON.stringify(next ?? ""),
    };
  });
  setAgentFacade({ ...original, prompt: prompt as never });
  return prompt;
}

const base = { model: { id: "judge" }, apiKey: "k" };
const ctx = (metadata?: Record<string, unknown>, input = "q"): ScoreContext => ({
  input,
  ...(metadata !== undefined && { metadata }),
  toolCalls: [],
});
const claims = (...list: string[]) => ({ claims: list });
const support = (...flags: boolean[]) => ({
  verdicts: flags.map((supported, index) => ({ index, supported })),
});
const relevance = (...flags: boolean[]) => ({
  verdicts: flags.map((relevant, index) => ({ index, relevant })),
});

describe("summarization", () => {
  it("summarization scorer returns the lower of faithfulness and coverage", async () => {
    // Every claim of the summary holds, but it left out two of the source's three points.
    const prompt = script(
      claims("A"),
      support(true),
      claims("A", "B", "C"),
      support(true, false, false),
    );
    const low = await Scorers.summarization(base).score("A.", undefined, ctx({ source: "A B C" }));
    expect(low.score).toBeCloseTo(1 / 3);
    expect(low.reason).toContain("coverage=0.33");
    expect(low.reason).toContain("B");
    expect(prompt).toHaveBeenCalledTimes(4);

    // The other way round: it covers the source and adds a claim the source does not make.
    script(claims("A", "Z"), support(true, false), claims("A"), support(true));
    const invented = await Scorers.summarization(base).score(
      "A. Z.",
      undefined,
      ctx({ source: "A" }),
    );
    expect(invented.score).toBeCloseTo(1 / 2);
    expect(invented.reason).toContain("faithfulness=0.50");
    expect(invented.reason).toContain("Z");
  });

  it("reads the source from the row's input when the metadata has none", async () => {
    const prompt = script(claims("A"), support(true), claims("A"), support(true));
    const r = await Scorers.summarization(base).score("A.", undefined, ctx(undefined, "the text"));
    expect(r.score).toBe(1);
    expect(prompt.mock.calls[1]?.[0]).toContain("the text");
  });

  it("gives an empty summary 0, and asks the judge nothing", async () => {
    const prompt = script();
    const r = await Scorers.summarization(base).score("  ", undefined, ctx({ source: "A" }));
    expect(r).toEqual({ score: 0, reason: "summary_empty" });
    expect(prompt).not.toHaveBeenCalled();
  });

  it("scores 0 when a judge reply cannot be read", async () => {
    script(claims("A"), support(true), "nope");
    const r = await Scorers.summarization(base).score("A.", undefined, ctx({ source: "A" }));
    expect(r).toEqual({ score: 0, reason: "judge_unparseable" });
  });
});

describe("context recall", () => {
  it("scores the share of the reference answer the passages support", async () => {
    const prompt = script(claims("A", "B"), support(true, false));
    const r = await Scorers.contextRecall(base).score("anything", "A and B", ctx({ context: "A" }));
    expect(r.score).toBeCloseTo(1 / 2);
    expect(r.reason).toContain("B");
    expect(prompt.mock.calls[0]?.[0]).toContain("A and B");
    expect(prompt.mock.calls[0]?.[0]).not.toContain("anything");
  });

  it("needs a reference answer and passages", async () => {
    const prompt = script();
    const scorer = Scorers.contextRecall(base);
    expect(await scorer.score("o", undefined, ctx({ context: "A" }))).toEqual({
      score: 0,
      reason: "expected_not_string",
    });
    expect(await scorer.score("o", "A", ctx())).toEqual({ score: 0, reason: "context_missing" });
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe("context precision", () => {
  const passages = { context: ["p0", "p1", "p2"] };

  it("is higher when the useful passages come first", async () => {
    script(relevance(true, true, false));
    const first = await Scorers.contextPrecision(base).score("o", "e", ctx(passages));
    script(relevance(false, true, true));
    const last = await Scorers.contextPrecision(base).score("o", "e", ctx(passages));
    expect(first.score).toBe(1);
    // Average precision: (1/2 + 2/3) / 2.
    expect(last.score).toBeCloseTo(7 / 12);
    expect(last.reason).toContain("0");
  });

  it("scores 0 when no passage is useful", async () => {
    script(relevance(false, false, false));
    const r = await Scorers.contextPrecision(base).score("o", "e", ctx(passages));
    expect(r).toEqual({ score: 0, reason: "no_relevant_passage" });
  });

  it("refuses verdicts that skip a passage", async () => {
    script(relevance(true, true));
    const r = await Scorers.contextPrecision(base).score("o", "e", ctx(passages));
    expect(r).toEqual({ score: 0, reason: "judge_unparseable" });
  });
});
