import { expect, it } from "vitest";
import { Eval } from "../../src/eval.js";

/*
 * classify runs once per row after scoring. A classifier that throws on one row is that row's
 * problem: the run still resolves with every row, and the failure is recorded where it happened.
 */

it("resolves with every row and records the classifier failure on the row that threw", async () => {
  const test = Eval.create({
    name: "classifier-throws-on-one-row",
    concurrency: 1,
    dataset: ["a", "bad", "c"].map((input) => ({ input })),
    scorers: [() => ({ score: 1 })],
    agent: {
      agentId: "fake",
      async send(input: string) {
        const result = input === "bad" ? "oops" : '{"label":"ok"}';
        return { wait: async () => ({ status: "finished", result }) };
      },
    } as never,
  });

  const run = await test.run({
    classify: (row) => (JSON.parse(row.output) as { label: string }).label,
  });

  expect(run.rows.map((row) => row.input)).toEqual(["a", "bad", "c"]);
  expect(run.rows.map((row) => row.outcome)).toEqual(["ok", undefined, "ok"]);
  expect(run.rows[1]?.classifyError).toContain("is not valid JSON");
});
