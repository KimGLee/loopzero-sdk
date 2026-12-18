/**
 * `ctx.suspend()` inside an fn step that carries a retry policy pauses the run on the attempt
 * that called it. The suspension is not a failure, so the retry loop must not run the handler
 * again, and the suspended step result counts the executions that really happened.
 */

import { afterEach, describe, expect, it } from "vitest";
import { __resetSnapshotStoresForTests } from "../../src/internal/workflow/snapshot-store.js";
import { fn, Workflow } from "../../src/workflow.js";

describe("ctx.suspend under a retry policy", () => {
  afterEach(() => {
    __resetSnapshotStoresForTests();
  });

  it("suspends on the first attempt without running the handler again", async () => {
    let calls = 0;
    const run = await Workflow.create({ name: "suspend-retry-once" })
      .then(
        fn<number, never>(
          "approve",
          async (_input, ctx) => {
            calls += 1;
            return ctx.suspend({ why: "approval" });
          },
          { retry: { maxAttempts: 3, initialBackoffMs: 0 } },
        ),
      )
      .commit()
      .run(1);

    expect(run.status).toBe("suspended");
    expect(calls).toBe(1);
    expect(run.stepResults[0]).toMatchObject({
      stepId: "approve",
      status: "suspended",
      attempts: 1,
    });
  });

  it("counts the failed attempts that came before the suspension", async () => {
    let calls = 0;
    const run = await Workflow.create({ name: "suspend-retry-after-failure" })
      .then(
        fn<number, never>(
          "approve",
          async (_input, ctx) => {
            calls += 1;
            if (calls === 1) throw new Error("transient");
            return ctx.suspend({ why: "approval" });
          },
          { retry: { maxAttempts: 3, initialBackoffMs: 0 } },
        ),
      )
      .commit()
      .run(1);

    expect(run.status).toBe("suspended");
    expect(calls).toBe(2);
    expect(run.stepResults[0]).toMatchObject({
      stepId: "approve",
      status: "suspended",
      attempts: 2,
    });
  });
});
