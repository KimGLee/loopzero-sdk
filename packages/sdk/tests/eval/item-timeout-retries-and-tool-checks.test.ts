/** Per-item timeout and retries on `Eval`, and the deterministic tool-call checks in `Scorers`. */
import { describe, expect, it } from "vitest";
import type { ScoreContext, ScoredToolCall } from "../../src/eval.js";
import { Eval, Scorers } from "../../src/eval.js";
import type { SDKAgent } from "../../src/types/agent.js";

type Outcome = { status: "finished"; result: string } | { status: "error"; message: string };

/** An agent whose runs settle as `outcomes` says, one per send; `"hang"` never settles. */
function scriptedAgent(outcomes: Array<Outcome | "hang">) {
  const calls = { sends: 0, cancels: 0 };
  const agent = {
    agentId: "scripted",
    send: () => {
      const outcome = outcomes[Math.min(calls.sends, outcomes.length - 1)] as Outcome | "hang";
      calls.sends += 1;
      return Promise.resolve({
        id: `r${calls.sends}`,
        events: async function* () {},
        cancel: () => {
          calls.cancels += 1;
          return Promise.resolve();
        },
        wait: () =>
          outcome === "hang"
            ? new Promise(() => {})
            : Promise.resolve(
                outcome.status === "finished"
                  ? outcome
                  : { status: "error" as const, error: new Error(outcome.message) },
              ),
      });
    },
  } as unknown as SDKAgent;
  return { agent, calls };
}

const always = { name: "always", score: () => ({ score: 1 }) };

function ctx(calls: Array<[string, boolean]>): ScoreContext {
  return {
    input: "x",
    toolCalls: calls.map(([name, isError]) => ({ name, input: {}, isError }) as ScoredToolCall),
  };
}

describe("eval item timeout and retries", () => {
  it("eval marks an item as error when it exceeds the item timeout", async () => {
    const { agent, calls } = scriptedAgent(["hang"]);
    const run = await Eval.create({
      name: "item-timeout",
      dataset: [{ input: "slow" }],
      scorers: [always],
      agent,
      itemTimeoutMs: 50,
    }).run();

    expect(run.rows[0]?.error).toBe("item timed out after 50ms");
    expect(run.rows[0]?.meanScore).toBe(0);
    expect(calls.cancels).toBe(1);
  });

  it("retries a failed item up to maxRetries and scores the attempt that finished", async () => {
    const { agent, calls } = scriptedAgent([
      { status: "error", message: "rate limited" },
      { status: "finished", result: "ok" },
    ]);
    const run = await Eval.create({
      name: "item-retry",
      dataset: [{ input: "flaky" }],
      scorers: [always],
      agent,
      maxRetries: 1,
    }).run();

    expect(calls.sends).toBe(2);
    expect(run.rows[0]?.error).toBeUndefined();
    expect(run.rows[0]?.output).toBe("ok");
  });

  it("keeps the last error once the retries run out", async () => {
    const { agent, calls } = scriptedAgent([{ status: "error", message: "down" }]);
    const run = await Eval.create({
      name: "item-retry-exhausted",
      dataset: [{ input: "broken" }],
      scorers: [always],
      agent,
      maxRetries: 2,
    }).run();

    expect(calls.sends).toBe(3);
    expect(run.rows[0]?.error).toBe("down");
  });

  it("refuses an itemTimeoutMs that is not a positive number", () => {
    const { agent } = scriptedAgent([{ status: "finished", result: "ok" }]);
    expect(() =>
      Eval.create({
        name: "bad-timeout",
        dataset: [{ input: "x" }],
        scorers: [always],
        agent,
        itemTimeoutMs: 0,
      }),
    ).toThrow(/itemTimeoutMs must be > 0/);
  });

  it("refuses a maxRetries outside 0 to 10", () => {
    const { agent } = scriptedAgent([{ status: "finished", result: "ok" }]);
    expect(() =>
      Eval.create({
        name: "bad-retries",
        dataset: [{ input: "x" }],
        scorers: [always],
        agent,
        maxRetries: 11,
      }),
    ).toThrow(/maxRetries must be <= 10/);
  });
});

describe("tool-call checks", () => {
  it("maxToolCalls passes at the limit and fails above it", async () => {
    const check = Scorers.maxToolCalls(2);
    expect(
      await check.score(
        "",
        undefined,
        ctx([
          ["a", false],
          ["b", false],
        ]),
      ),
    ).toEqual({ score: 1 });
    expect(
      await check.score(
        "",
        undefined,
        ctx([
          ["a", false],
          ["b", false],
          ["c", false],
        ]),
      ),
    ).toEqual({
      score: 0,
      reason: "3 tool calls, more than 2",
    });
  });

  it("noToolErrors fails when any call errored and names it", async () => {
    const check = Scorers.noToolErrors();
    expect(await check.score("", undefined, ctx([["a", false]]))).toEqual({ score: 1 });
    expect(
      await check.score(
        "",
        undefined,
        ctx([
          ["a", false],
          ["b", true],
        ]),
      ),
    ).toEqual({
      score: 0,
      reason: "tool calls failed: b",
    });
  });

  it("didNotCall fails when the forbidden tool was called", async () => {
    const check = Scorers.didNotCall("delete_file");
    expect(await check.score("", undefined, ctx([["read_file", false]]))).toEqual({ score: 1 });
    expect(await check.score("", undefined, ctx([["delete_file", false]]))).toEqual({
      score: 0,
      reason: "called delete_file 1 time(s)",
    });
  });

  it("didCall fails when the required tool was never called", async () => {
    const check = Scorers.didCall("search");
    expect(await check.score("", undefined, ctx([["search", false]]))).toEqual({ score: 1 });
    expect(await check.score("", undefined, ctx([["read_file", false]]))).toEqual({
      score: 0,
      reason: "never called search",
    });
  });
});
