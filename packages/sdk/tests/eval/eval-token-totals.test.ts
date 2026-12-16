import { describe, expect, it } from "vitest";

import { Eval } from "../../src/eval.js";
import type { SDKAgent } from "../../src/index.js";
import type { RunResult } from "../../src/types/run.js";

const usage = { inputTokens: 100, outputTokens: 20, totalTokens: 120 };

function evalOf(results: RunResult[], extra: object = {}) {
  let turn = 0;
  const agent = {
    agentId: "fake",
    send: async () => {
      const result = results[turn++];
      return { id: "r", wait: async () => result };
    },
  } as unknown as SDKAgent;
  const dataset = [{ input: "a", followUps: ["b"] }];
  return Eval.create({ name: "cost", agent, dataset, scorers: [() => ({ score: 1 })], ...extra });
}

describe("the token totals of an eval run", () => {
  it("add up every message of a row", async () => {
    const answered: RunResult = { id: "r", status: "finished", result: "ok", usage };

    const run = await evalOf([answered, answered]).run();

    expect(run.rows[0]).toMatchObject({ tokensIn: 200, tokensOut: 40 });
    expect(run.aggregate).toMatchObject({ tokensInTotal: 200, tokensOutTotal: 40 });
  });

  it("count the attempts that failed", async () => {
    const answered: RunResult = { id: "r", status: "finished", result: "ok", usage };
    const failed: RunResult = { id: "r", status: "error", usage };

    const run = await evalOf([failed, answered, answered], { maxRetries: 1 }).run();

    expect(run.aggregate).toMatchObject({ tokensInTotal: 300, tokensOutTotal: 60 });
  });

  it("leave the row without them when the agent reports no usage", async () => {
    const silent: RunResult = { id: "r", status: "finished", result: "ok" };

    const run = await evalOf([silent, silent]).run();

    expect(run.rows[0]).not.toHaveProperty("tokensIn");
  });
});
