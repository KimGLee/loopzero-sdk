import { expect, it, vi } from "vitest";

const started = vi.hoisted(() => [] as string[]);
vi.mock("../../src/internal/workflow/telemetry.js", async (load) => {
  const real = await load<typeof import("../../src/internal/workflow/telemetry.js")>();
  return {
    ...real,
    startWorkflowStepSpan: (info: { stepId: string; kind: string; attempt: number }) => {
      started.push(info.stepId);
      return real.startWorkflowStepSpan(info);
    },
  };
});

const { fn, Workflow } = await import("../../src/workflow.js");

it("a step inside a parallel step gets its own span", async () => {
  const wf = Workflow.create({ name: "nested" })
    .parallel([[fn("left", () => 1)], [fn("right", () => 2)]], { id: "both" })
    .commit();

  await wf.run(undefined);

  expect(started.toSorted()).toEqual(["both", "left", "right"]);
});
