import type { WorkflowCursor } from "loopzero-sdk/workflow";
import { describe, expect, it } from "vitest";

import { take } from "../src/function.js";
import type { LogEntry, RunLog } from "../src/run-log.js";

const fresh = { startedAt: 1 } as unknown as WorkflowCursor;
const waiting = { startedAt: 2 } as unknown as WorkflowCursor;
const suspended = { type: "suspended", request: "q0", cursor: waiting } as unknown as LogEntry;

function logOf(...entries: LogEntry[]): RunLog {
  return { append: async (entry) => void entries.push(entry), read: async () => [...entries] };
}

const asRun = (by: string) => ({ by, request: by, resuming: false });
const asResume = (by: string) => ({ by, request: by, resuming: true });

describe("take", () => {
  it("answers a repeated start as it answered the first one", async () => {
    const log = logOf();

    const answers = [
      await take(log, asRun("i1"), () => fresh),
      await take(log, asRun("i1"), () => fresh),
    ];

    expect(answers).toEqual([fresh, fresh]);
    expect(await log.read()).toEqual([{ type: "started", by: "i1" }]);
  });

  it("answers a repeated resume as it answered the first one", async () => {
    const log = logOf({ type: "started", by: "i1" }, suspended);

    const answers = [
      await take(log, asResume("i2"), () => fresh),
      await take(log, asResume("i2"), () => fresh),
    ];

    expect(answers).toEqual([waiting, waiting]);
    expect(await log.read()).toHaveLength(3);
  });

  it("gives a run to one of two Inngest runs", async () => {
    const log = logOf();
    await take(log, asRun("i1"), () => fresh);

    expect(await take(log, asRun("i2"), () => fresh)).toBeUndefined();
    expect(await take(log, asResume("i3"), () => fresh)).toBeUndefined();
  });

  it("does not start a run its caller cancelled before Inngest got to it", async () => {
    const log = logOf({ type: "ended", request: "i1" } as unknown as LogEntry);

    expect(await take(log, asRun("i1"), () => fresh)).toBeUndefined();
    expect(await log.read()).toHaveLength(1);
  });
});
