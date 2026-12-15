/** A workflow stepped through a stored cursor ends as the default engine ends it. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { __resetSnapshotStoresForTests } from "../../src/internal/workflow/snapshot-store.js";
import {
  advanceWorkflow,
  fn,
  startWorkflowCursor,
  Workflow,
  type WorkflowAdvance,
  type WorkflowCursor,
  type WorkflowRun,
} from "../../src/workflow.js";

afterEach(() => __resetSnapshotStoresForTests());

/** What an engine does: keep only JSON between steps, and sleep by itself. */
async function drive(
  workflow: Workflow<never, unknown>,
  from: WorkflowCursor,
  payload?: unknown,
): Promise<{ last: Exclude<WorkflowAdvance, { status: "running" }>; advances: number }> {
  let cursor = from;
  let given = payload;
  for (let advances = 1; ; advances++) {
    const stored = JSON.parse(JSON.stringify(cursor)) as WorkflowCursor;
    const step = await advanceWorkflow(workflow, stored, {
      payload: given,
      slept: stored.sleepMs !== undefined,
    });
    if (step.status !== "running") return { last: step, advances };
    cursor = step.cursor;
    given = undefined;
  }
}

/** The run without what two executions can never share: its id and its clock. */
function comparable(run: WorkflowRun): unknown {
  const { id: _id, startedAt: _s, endedAt: _e, stepResults, ...rest } = run;
  return { ...rest, stepResults: stepResults.map(({ durationMs: _d, ...r }) => r) };
}

const upper = fn<string, string>("upper", (s) => s.toUpperCase());

describe("advanceWorkflow", () => {
  it.each([
    [
      "completes",
      () =>
        Workflow.create<string, string>({ name: "w", outputSchema: z.string() })
          .then<number>(fn<string, number>("count", (s) => s.length))
          .then<string>(fn<number, string>("text", (n) => String(n)))
          .commit(),
    ],
    [
      "fails its output schema",
      () =>
        Workflow.create<string, string>({ name: "w", outputSchema: z.literal("no") })
          .then<string>(upper)
          .commit(),
    ],
    [
      "fails its input schema",
      () =>
        Workflow.create<string, string>({ name: "w", inputSchema: z.string().min(99) })
          .then<string>(upper)
          .commit(),
    ],
    [
      "fails and compensates the steps before",
      () =>
        Workflow.create<string, string>({ name: "w" })
          .then<string>(fn<string, string>("pay", (s) => s, { compensate: () => {} }))
          .then<string>(fn<string, string>("book", (s) => s, { compensate: () => {} }))
          .then<string>(
            fn<string, string>("ship", () => {
              throw new Error("no truck");
            }),
          )
          .commit(),
    ],
    [
      "shares state between steps",
      () =>
        Workflow.create<string, unknown>({ name: "w", initialState: { seen: 0 } })
          .then<string>(
            fn<string, string>("set", (s, ctx) => {
              ctx.setState({ seen: 1 });
              return s;
            }),
          )
          .then<unknown>(fn<string, unknown>("get", (_s, ctx) => ctx.state))
          .commit(),
    ],
  ])("ends as the default engine when the run %s", async (_label, build) => {
    const expected = await build().run("abc");
    const cursor = startWorkflowCursor(build(), { runId: "r1", input: "abc" });

    const { last } = await drive(build(), cursor);

    expect(last.run.id).toBe("r1");
    expect(comparable(last.run)).toEqual(comparable(expected));
  });

  it("suspends and resumes with the default engine's runs", async () => {
    const build = () =>
      Workflow.create<string, string>({ name: "approval" })
        .then<string>(upper)
        .suspend({ id: "approve", decision: "approved" })
        .then<string>(fn<string, string>("publish", (s) => `${s}!`))
        .then<string>(fn<string, string>("announce", (s) => `${s}?`))
        .commit();
    const suspended = await build().run("draft");
    const resumed = await Workflow.resume({
      workflow: build(),
      runId: suspended.id,
      payload: { approved: true },
    });

    const first = await drive(
      build(),
      startWorkflowCursor(build(), { runId: "r1", input: "draft" }),
    );
    if (first.last.status !== "suspended") throw new Error(`ended as ${first.last.status}`);
    const second = await drive(build(), first.last.cursor, { approved: true });

    expect(comparable(first.last.run)).toEqual(comparable(suspended));
    expect(comparable(second.last.run)).toEqual(comparable(resumed));
  });

  it("gives the payload of a suspended step to the next one", async () => {
    const build = () =>
      Workflow.create<string, string>({ name: "ask" })
        .then<string>(
          fn<string, string>("ask", async (_s, ctx) => {
            await ctx.suspend({ question: "color?" });
            return "never";
          }),
        )
        .then<string>(fn<string, string>("use", (answer) => `got ${answer}`))
        .commit();
    const first = await drive(build(), startWorkflowCursor(build(), { runId: "r1", input: "" }));
    if (first.last.status !== "suspended") throw new Error(`ended as ${first.last.status}`);

    const { last } = await drive(build(), first.last.cursor, "blue");

    expect(first.last.cursor.snapshot.suspendedPayload).toEqual({ question: "color?" });
    expect(last.run.output).toBe("got blue");
  });

  it("leaves a sleep to the engine", async () => {
    const workflow = Workflow.create<string, string>({ name: "w" })
      .then<string>(upper)
      .sleep(3_600_000, "nap")
      .then<string>(fn<string, string>("wake", (s) => `${s} awake`))
      .commit();

    const { last, advances } = await drive(
      workflow,
      startWorkflowCursor(workflow, { runId: "r1", input: "a" }),
    );

    expect(last.run.output).toBe("A awake");
    expect(advances).toBe(3);
  });

  it("gives a compensation the input and output its step had", async () => {
    const undo = vi.fn();
    const workflow = Workflow.create<string, string>({ name: "w" })
      .then<string>(fn<string, string>("pay", (s) => `${s}-paid`, { compensate: undo }))
      .then<string>(
        fn<string, string>("ship", () => {
          throw new Error("no truck");
        }),
      )
      .commit();

    await drive(workflow, startWorkflowCursor(workflow, { runId: "r1", input: "order" }));

    expect(undo).toHaveBeenCalledExactlyOnceWith(
      "order",
      "order-paid",
      expect.objectContaining({ message: "no truck" }),
    );
  });

  it("does not compensate the step that suspended", async () => {
    const undo = vi.fn();
    const workflow = Workflow.create<string, string>({ name: "w" })
      .then<string>(fn<string, string>("ask", (_s, ctx) => ctx.suspend(), { compensate: undo }))
      .then<string>(
        fn<string, string>("ship", () => {
          throw new Error("no truck");
        }),
      )
      .commit();
    const { last } = await drive(
      workflow,
      startWorkflowCursor(workflow, { runId: "r1", input: "x" }),
    );
    if (last.status !== "suspended") throw new Error("expected it to suspend");

    const resumed = await drive(workflow, last.cursor, "yes");

    expect(resumed.last.run.status).toBe("failed");
    expect(undo).not.toHaveBeenCalled();
  });

  it("checks the run's input once, against the input of the run", async () => {
    const workflow = Workflow.create<string, number>({ name: "w", inputSchema: z.string() })
      .then<number>(fn<string, number>("count", (s) => s.length))
      .then<number>(fn<number, number>("double", (n) => n * 2))
      .commit();

    const { last } = await drive(
      workflow,
      startWorkflowCursor(workflow, { runId: "r1", input: "abc" }),
    );

    expect(last.run.output).toBe(6);
  });

  it("leaves a sleep before the first step to the engine", () => {
    const workflow = Workflow.create<string, string>({ name: "w" })
      .sleep(60_000, "wait")
      .then<string>(upper)
      .commit();

    expect(startWorkflowCursor(workflow, { runId: "r1", input: "x" }).sleepMs).toBe(60_000);
  });

  it("dates the run from its first step", async () => {
    const workflow = Workflow.create<string, string>({ name: "w" }).then<string>(upper).commit();
    const start = startWorkflowCursor(workflow, { runId: "r1", input: "x" });

    const { last } = await drive(workflow, { ...start, startedAt: 1_000 });

    expect(last.run.startedAt).toBe(1_000);
  });

  it("cancels the run when the signal aborts", async () => {
    const workflow = Workflow.create<string, string>({ name: "w" }).then<string>(upper).commit();

    const step = await advanceWorkflow(
      workflow,
      startWorkflowCursor(workflow, { runId: "r1", input: "x" }),
      { signal: AbortSignal.abort() },
    );

    expect(step).toMatchObject({ status: "ended", run: { status: "cancelled" } });
  });

  it("refuses a payload its schema does not take as it refuses a decision", async () => {
    const workflow = Workflow.create<string, number>({ name: "w" })
      .suspend({ id: "ask", payloadSchema: z.number() })
      .commit();
    const { last } = await drive(
      workflow,
      startWorkflowCursor(workflow, { runId: "r1", input: "x" }),
    );
    if (last.status !== "suspended") throw new Error("expected it to suspend");

    await expect(advanceWorkflow(workflow, last.cursor, { payload: "two" })).rejects.toMatchObject({
      code: "workflow_resume_payload_invalid",
    });
  });

  it("refuses a cursor of another workflow", async () => {
    const a = Workflow.create<string, string>({ name: "a" }).then<string>(upper).commit();
    const b = Workflow.create<string, string>({ name: "b" }).then<string>(upper).commit();

    await expect(
      advanceWorkflow(b, startWorkflowCursor(a, { runId: "r1", input: "x" })),
    ).rejects.toMatchObject({ code: "workflow_resume_workflow_mismatch" });
  });
});
