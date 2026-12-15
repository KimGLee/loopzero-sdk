import type { WorkflowCursor, WorkflowRun } from "loopzero-sdk/workflow";
import { describe, expect, it } from "vitest";

import { answerTo, type LogEntry, stateOf } from "../src/run-log.js";

const cursor = { compensable: [], startedAt: 1 } as unknown as WorkflowCursor;
const run = { id: "r1", name: "w", status: "completed" } as WorkflowRun;

const started: LogEntry = { type: "started", by: "i1" };
const resumed: LogEntry = { type: "resumed", by: "i2" };
const suspended: LogEntry = { type: "suspended", request: "q1", cursor, run };
const ended: LogEntry = { type: "ended", request: "q1", run };
const refused: LogEntry = { type: "payload-refused", request: "q2", stepId: "s", message: "no" };

describe("stateOf", () => {
  it.each<[string, LogEntry[], unknown]>([
    ["nothing happened", [], { status: "absent" }],
    ["the run started", [started], { status: "running", by: "i1" }],
    ["it suspended", [started, suspended], { status: "suspended", cursor }],
    ["it was resumed", [started, suspended, resumed], { status: "running", by: "i2" }],
    [
      "the payload was refused",
      [started, suspended, resumed, refused],
      { status: "suspended", cursor },
    ],
    ["it ended", [started, ended], { status: "absent" }],
    [
      "it was cancelled before its last step reported",
      [started, ended, suspended],
      { status: "absent" },
    ],
    [
      "another request did not apply",
      [started, suspended, { type: "not-applied", request: "q3" }],
      { status: "suspended", cursor },
    ],
  ])("when %s", (_name, entries, state) => {
    expect(stateOf(entries)).toEqual(state);
  });
});

describe("answerTo", () => {
  it("keeps the first answer of a request", () => {
    expect(answerTo([started, ended, suspended], "q1")).toBe(ended);
  });

  it("has none for a request in progress", () => {
    expect(answerTo([started, suspended], "q2")).toBeUndefined();
  });
});
