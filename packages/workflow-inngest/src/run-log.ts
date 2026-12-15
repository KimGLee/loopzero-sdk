/**
 * What happened to a run, appended to the history of the workflow's store. Inngest has no call that
 * tells a caller where a run stands, so the function writes it here and the client reads it. Every
 * entry can be appended twice: Inngest repeats a step that died before its result was recorded.
 */

import type {
  WorkflowCursor,
  WorkflowHistoryEntry,
  WorkflowRun,
  WorkflowSnapshotStore,
} from "loopzero-sdk/workflow";

/** The part of a `WorkflowSnapshotStore` the adapter uses. */
export type RunLogStore = Pick<WorkflowSnapshotStore, "appendHistory" | "history">;

/** `request` names the `run` or `resume` call an entry answers; `by` the Inngest run that did it. */
export type LogEntry =
  | { readonly type: "started"; readonly by: string }
  | { readonly type: "resumed"; readonly by: string }
  | {
      readonly type: "suspended";
      readonly request: string;
      readonly cursor: WorkflowCursor;
      readonly run: WorkflowRun;
    }
  | { readonly type: "ended"; readonly request: string; readonly run: WorkflowRun }
  | {
      readonly type: "payload-refused";
      readonly request: string;
      readonly stepId: string;
      readonly message: string;
    }
  /** The call did not apply: a `run` of an id in progress, or a `resume` of a run not suspended. */
  | { readonly type: "not-applied"; readonly request: string }
  /** Inngest gave up on the call before it took the run, which is as it was. */
  | { readonly type: "gave-up"; readonly request: string; readonly message: string };

/** The `stepId` of the adapter's history entries, which no step can have. */
const LOG_STEP_ID = "inngest:run-log";

export interface RunLog {
  append(entry: LogEntry): Promise<void>;
  read(): Promise<ReadonlyArray<LogEntry>>;
}

export function runLog(store: RunLogStore, workflowName: string, runId: string): RunLog {
  return {
    append: (entry) =>
      store.appendHistory({
        runId,
        workflowName,
        stepId: LOG_STEP_ID,
        output: entry,
        at: Date.now(),
      }),
    read: async () =>
      (await store.history(runId))
        .filter((e: WorkflowHistoryEntry) => e.stepId === LOG_STEP_ID)
        .map((e) => e.output as LogEntry),
  };
}

export type RunState =
  | { readonly status: "absent" }
  | { readonly status: "running"; readonly by: string }
  | { readonly status: "suspended"; readonly cursor: WorkflowCursor };

/** Where the log leaves the run. A run that ended is absent: its id is free again. */
export function stateOf(entries: ReadonlyArray<LogEntry>): RunState {
  let state: RunState = { status: "absent" };
  let suspended: RunState = state;
  for (const entry of entries) {
    switch (entry.type) {
      case "started":
      case "resumed":
        state = { status: "running", by: entry.by };
        break;
      case "suspended":
        // A step that was under way when the run was cancelled reports after the end.
        if (state.status === "running") {
          suspended = { status: "suspended", cursor: entry.cursor };
          state = suspended;
        }
        break;
      case "payload-refused":
        if (state.status === "running") state = suspended;
        break;
      case "ended":
        state = { status: "absent" };
        break;
      case "not-applied":
      case "gave-up":
        break;
    }
  }
  return state;
}

/** The answer to the call `request` names, once there is one. */
export function answerTo(entries: ReadonlyArray<LogEntry>, request: string) {
  return entries.find(
    (e): e is Extract<LogEntry, { request: string }> => "request" in e && e.request === request,
  );
}
