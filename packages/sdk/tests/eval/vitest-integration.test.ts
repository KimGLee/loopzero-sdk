import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { Reporter } from "vitest/node";

import { EvalReporter, evalMatchers } from "../../src/eval/vitest.js";
import { Scorers } from "../../src/scorers.js";
import { runOf } from "./fixtures/eval-run.js";

expect.extend(evalMatchers);

const cleanup: string[] = [];
afterEach(async () => {
  for (const dir of cleanup.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("eval matchers", () => {
  it("fails a run below the limit, and names the metric", () => {
    const run = runOf("support", { tone: 0.6, facts: 0.9 });
    expect(run).toMeetEvalThresholds({ minMeanScore: 0.7 });
    expect(() => expect(run).toMeetEvalThresholds({ perScorer: { tone: 0.8 } })).toThrow(
      /perScorer\.tone: required 0\.8, got 0\.6/,
    );
    expect(run).not.toMeetEvalThresholds({ minMeanScore: 0.95 });
  });

  it("scores one output, and fails below the limit with the scorer's reason", async () => {
    await expect("Paris").toScoreAtLeast(Scorers.exactMatch(), 1, { expected: "Paris" });
    await expect(
      expect("London").toScoreAtLeast(Scorers.exactMatch(), 1, { expected: "Paris" }),
    ).rejects.toThrow(/exact-match scored 0, below 1 \(mismatch\)/);
  });

  it("refuses a limit that no score could miss or meet", async () => {
    await expect(
      expect("a").toScoreAtLeast(Scorers.exactMatch(), 80, { expected: "a" }),
    ).rejects.toThrow(/between 0 and 1/);
  });

  it("says so when the value is not an eval run", () => {
    expect(() => expect({}).toMeetEvalThresholds({ minMeanScore: 0 })).toThrow(/EvalRun/);
  });
});

describe("eval reporter", () => {
  it("fits vitest's reporter interface", () => {
    const reporter: Reporter = new EvalReporter();
    expect(typeof reporter.onTestRunEnd).toBe("function");
  });

  it("makes a low score fail a vitest run, and prints every score", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eval-reporter-"));
    cleanup.push(dir);
    const outputFile = join(dir, "scores.json");
    const bin = join(
      dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
      "vitest.mjs",
    );
    const fixture = join(import.meta.dirname, "fixtures", "vitest-reporter");
    const failed = await promisify(execFile)(process.execPath, [bin, "run", "--root", fixture], {
      env: { ...process.env, EVAL_SCORES_FILE: outputFile, NO_COLOR: "1" },
    }).then(
      () => undefined,
      (err: { code: number; stdout: string }) => err,
    );
    expect(failed?.code).toBe(1);
    expect(failed?.stdout).toMatch(/ok\s+support\s+0\.90/);
    expect(failed?.stdout).toMatch(/low\s+refunds\s+0\.40/);

    const written = JSON.parse(await readFile(outputFile, "utf8"));
    expect(written.map((r: { name: string; pass: boolean }) => [r.name, r.pass])).toEqual([
      ["support", true],
      ["refunds", false],
      ["exact-match", true],
    ]);
    expect(written[0].test).toContain("a run over the limit");
  }, 60_000);
});
