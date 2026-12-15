/** The Inngest function a workflow runs as: one step of it per Inngest step. */

import type { Inngest, InngestFunction } from "inngest";
import {
  advanceWorkflow,
  startWorkflowCursor,
  type Workflow,
  type WorkflowAdvance,
  type WorkflowCursor,
  WorkflowResumePayloadError,
} from "loopzero-sdk/workflow";
import { answerTo, type RunLog, type RunLogStore, runLog, stateOf } from "./run-log.js";

/** The data of the `run` and `resume` events. */
export interface RequestData {
  readonly runId: string;
  readonly request: string;
  readonly input?: unknown;
  readonly payload?: unknown;
}

export function eventNames(workflowName: string) {
  const event = (verb: string) => `loopzero/workflow.${workflowName}.${verb}`;
  return { run: event("run"), resume: event("resume"), cancel: event("cancel") };
}

type StepOutcome =
  | WorkflowAdvance
  | { readonly status: "payload-refused"; readonly stepId: string; readonly message: string };

type SettledOutcome = Exclude<StepOutcome, { status: "running" }>;

/** What Inngest passes to `onFailure`, of which its untyped client says nothing. */
interface FailureContext {
  readonly event: {
    readonly data: { readonly run_id: string; readonly event: { data: RequestData } };
  };
  readonly error: Error;
}

/** The two Inngest step tools used here. */
interface StepTools {
  run<T>(id: string, body: () => Promise<T>): Promise<unknown>;
  sleep(id: string, ms: number): Promise<void>;
}

async function advance<TInput, TOutput>(
  workflow: Workflow<TInput, TOutput>,
  cursor: WorkflowCursor,
  given: { payload?: unknown; slept?: boolean },
): Promise<StepOutcome> {
  try {
    return await advanceWorkflow(workflow, cursor, given);
  } catch (err) {
    if (!(err instanceof WorkflowResumePayloadError)) throw err;
    return {
      status: "payload-refused",
      stepId: cursor.snapshot.currentStepId,
      message: err.message,
    };
  }
}

/**
 * Take the run for the Inngest run `by`, and return the cursor to continue from. `undefined` when the
 * request does not apply. Inngest runs one step at a time per run id, so nothing comes between the
 * read and the write.
 */
export async function take(
  log: RunLog,
  { by, request, resuming }: { by: string; request: string; resuming: boolean },
  start: () => WorkflowCursor,
): Promise<WorkflowCursor | undefined> {
  const entries = await log.read();
  // The caller cancelled it before Inngest got here.
  if (answerTo(entries, request) !== undefined) return undefined;
  const state = stateOf(entries);
  if (state.status === "running" && state.by === by) {
    // This step ran before and its result was lost: answer as it did then.
    return resuming ? lastSuspension(entries) : start();
  }
  if (resuming) {
    if (state.status !== "suspended") return undefined;
    await log.append({ type: "resumed", by });
    return state.cursor;
  }
  if (state.status !== "absent") return undefined;
  await log.append({ type: "started", by });
  return start();
}

function lastSuspension(entries: Awaited<ReturnType<RunLog["read"]>>): WorkflowCursor | undefined {
  return entries.reduce<WorkflowCursor | undefined>(
    (found, e) => (e.type === "suspended" ? e.cursor : found),
    undefined,
  );
}

async function settle(log: RunLog, request: string, outcome: SettledOutcome): Promise<void> {
  switch (outcome.status) {
    case "ended":
      return log.append({ type: "ended", request, run: outcome.run });
    case "suspended":
      return log.append({ type: "suspended", request, cursor: outcome.cursor, run: outcome.run });
    case "payload-refused": {
      const { stepId, message } = outcome;
      return log.append({ type: "payload-refused", request, stepId, message });
    }
  }
}

/**
 * An Inngest step threw on every try. The workflow is not at fault, and its run ends as failed; a
 * request that never took the run leaves it alone.
 */
async function settleFailure(
  log: RunLog,
  failure: { by: string; name: string; error: Error; data: RequestData },
): Promise<void> {
  const { by, name, error, data } = failure;
  const state = stateOf(await log.read());
  if (state.status !== "running" || state.by !== by) {
    return log.append({ type: "gave-up", request: data.request, message: error.message });
  }
  const now = Date.now();
  return log.append({
    type: "ended",
    request: data.request,
    run: {
      id: data.runId,
      name,
      status: "failed",
      startedAt: now,
      endedAt: now,
      stepResults: [],
      error: { name: error.name, message: error.message },
    },
  });
}

/** Run the workflow from `from` until it suspends, ends or refuses the payload. */
async function runSteps<TInput, TOutput>(
  workflow: Workflow<TInput, TOutput>,
  step: StepTools,
  from: WorkflowCursor,
  resume: { payload?: unknown },
): Promise<SettledOutcome> {
  let cursor = from;
  let given = resume;
  for (;;) {
    const at = cursor;
    const slept = at.sleepMs !== undefined;
    const after = at.snapshot.currentStepId || "start";
    if (at.sleepMs !== undefined) await step.sleep(`sleep after ${after}`, at.sleepMs);
    const payload = given;
    const outcome = (await step.run(`step after ${after}`, () =>
      advance(workflow, at, { ...payload, slept }),
    )) as StepOutcome;
    if (outcome.status !== "running") return outcome;
    cursor = outcome.cursor;
    given = {};
  }
}

export function createWorkflowFunction<TInput, TOutput>(
  workflow: Workflow<TInput, TOutput>,
  options: {
    client: Inngest.Any;
    store: RunLogStore;
    retries: 0 | 1 | 2 | 3 | 4 | 5 | 10 | 15 | 20;
  },
): InngestFunction.Any {
  const { name } = workflow.describe();
  const events = eventNames(name);
  return options.client.createFunction(
    {
      id: `loopzero-workflow-${name}`,
      triggers: [{ event: events.run }, { event: events.resume }],
      retries: options.retries,
      // One step at a time per run, so two requests for one run cannot both take it.
      concurrency: { key: "event.data.runId", limit: 1 },
      cancelOn: [{ event: events.cancel, if: "event.data.runId == async.data.runId" }],
      // A step that threw on every try: the workflow is not at fault, and its run ends as failed.
      onFailure: async ({ event, error }: FailureContext) => {
        const { event: failed, run_id: by } = event.data;
        await settleFailure(runLog(options.store, name, failed.data.runId), {
          by,
          name,
          error,
          data: failed.data,
        });
      },
    },
    async ({ event, step, runId: by }) => {
      const { runId, request, input, payload } = event.data as RequestData;
      const resuming = event.name === events.resume;
      const log = runLog(options.store, name, runId);

      const taken = await step.run("take the run", async () => {
        const start = () => startWorkflowCursor(workflow, { runId, input: input as TInput });
        const cursor = await take(log, { by, request, resuming }, start);
        if (cursor === undefined) await log.append({ type: "not-applied", request });
        return { cursor };
      });
      const { cursor } = taken as { cursor?: WorkflowCursor };
      if (cursor === undefined) return undefined;

      const outcome = await runSteps(workflow, step, cursor, resuming ? { payload } : {});
      await step.run("report the run", () => settle(log, request, outcome));
      return outcome.status === "payload-refused" ? outcome : outcome.run;
    },
  );
}
