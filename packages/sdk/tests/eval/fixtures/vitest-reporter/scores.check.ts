import { expect, it } from "vitest";
import { evalMatchers } from "../../../../src/eval/vitest.js";
import { Scorers } from "../../../../src/scorers.js";
import { runOf } from "../eval-run.js";

expect.extend(evalMatchers);

it("a run over the limit", () => {
  expect(runOf("support", { tone: 0.9 })).toMeetEvalThresholds({ minMeanScore: 0.8 });
});

it("a run under the limit", () => {
  expect(runOf("refunds", { tone: 0.4 })).toMeetEvalThresholds({ minMeanScore: 0.8 });
});

it("one output", async () => {
  await expect("Paris").toScoreAtLeast(Scorers.exactMatch(), 1, { expected: "Paris" });
});
