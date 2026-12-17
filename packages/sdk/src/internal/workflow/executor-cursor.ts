/**
 * One top-level step at a time, for an engine that keeps the run itself (Temporal, Inngest).
 *
 * The step runs on the ordinary executor, with a lease that hands the snapshot back to the caller
 * in place of a store.
 *
 * Internal module, not part of the public API.
 */

import type {
  Step,
  WorkflowAdvance,
  WorkflowAdvanceOptions,
  WorkflowCursor,
  WorkflowOptions,
  WorkflowResumeOptions,
  WorkflowRun,
  WorkflowSnapshot,
} from "../../types/workflow.js";
import { WorkflowResumePayloadError } from "../../workflow-errors.js";
import { executeWorkflow, type InternalRunOpts } from "./executor.js";
import { type Compensable, failWithCompensation } from "./executor-compensation.js";
import {
  decisionResult,
  internalsOf,
  isCheckpoint,
  locateStep,
  planResume,
} from "./executor-resume.js";
import type { RunLease } from "./run-lease.js";

type AnyWorkflow = WorkflowResumeOptions["workflow"];

/** How long the step after `stepIdx` sleeps, when it is a sleep: the engine's to wait. */
function sleepAfter(steps: ReadonlyArray<Step>, stepIdx: number): { sleepMs?: number } {
  const next = steps[stepIdx + 1];
  return next?.kind === "sleep" ? { sleepMs: next.durationMs } : {};
}

export function startCursor(
  workflow: AnyWorkflow,
  start: { runId: string; input: unknown },
): WorkflowCursor {
  const { options, steps } = internalsOf(workflow);
  const now = Date.now();
  return {
    snapshot: {
      _schemaVersion: 3,
      status: "running",
      runId: start.runId,
      workflowName: options.name,
      currentStepId: "",
      stepResults: [],
      accumulatedInput: start.input,
      suspendedAt: now,
    },
    startedAt: now,
    compensable: [],
    ...sleepAfter(steps, -1),
  };
}

/** A lease that writes nowhere and keeps the last snapshot it was given. */
function capturingLease(): { lease: RunLease; saved: () => WorkflowSnapshot } {
  let last: WorkflowSnapshot | undefined;
  return {
    lease: {
      signal: new AbortController().signal,
      lost: false,
      confirm: () => Promise.resolve(true),
      save: async (snapshot) => {
        last = snapshot;
      },
      deleteSnapshot: () => Promise.resolve(),
      release: () => Promise.resolve(),
    },
    saved: () => {
      if (last === undefined) throw new Error("the step ended without a snapshot");
      return last;
    },
  };
}

function compensables(cursor: WorkflowCursor, steps: ReadonlyArray<Step>): Compensable[] {
  return cursor.compensable.flatMap(({ stepId, input, output }) => {
    const step = steps.find((s) => s.id === stepId);
    return step?.kind === "fn" && step.compensate !== undefined ? [{ step, input, output }] : [];
  });
}

/** The single step to run: none after a refused approval, an elapsed one when the engine slept. */
function sliceOf(remaining: ReadonlyArray<Step>, slept: boolean): ReadonlyArray<Step> {
  const [next] = remaining;
  if (next === undefined) return [];
  return [slept && next.kind === "sleep" ? { ...next, durationMs: 0 } : next];
}

/** The workflow's options for one step: nothing is persisted, and only the last output is the run's. */
function optionsForStep(options: WorkflowOptions, isLast: boolean): WorkflowOptions {
  const { outputSchema, ...rest } = options;
  return {
    ...rest,
    ...(isLast && outputSchema !== undefined ? { outputSchema } : {}),
    persistence: { backend: "memory", durability: "step" },
  };
}

/** The cursor's record of `step`, when it completed and can be undone. */
function newlyCompensable(
  step: Step | undefined,
  input: unknown,
  ended: WorkflowRun,
): WorkflowCursor["compensable"] {
  const undoable = step?.kind === "fn" && step.compensate !== undefined;
  if (!undoable || ended.status !== "completed") return [];
  return [{ stepId: step.id, input, output: ended.output }];
}

/**
 * Where the run continues. A payload its schema refuses throws the same error as a refused decision,
 * so an engine's adapter has one error to tell apart from a call it should repeat.
 */
function planOf(
  steps: ReadonlyArray<Step>,
  stepIdx: number,
  snapshot: WorkflowSnapshot,
  payload: unknown,
): ReturnType<typeof planResume> {
  try {
    return planResume(steps, stepIdx, snapshot, payload);
  } catch (err) {
    if (err instanceof WorkflowResumePayloadError) throw err;
    // The payload schema is the app's, from its own copy of zod, so its error has no class to match.
    const reason = err instanceof Error ? err.message : String(err);
    throw new WorkflowResumePayloadError(snapshot.runId, snapshot.currentStepId, reason, {
      cause: err,
    });
  }
}

/** The run so far, with the step about to run and what it runs on. */
function planStep(workflow: AnyWorkflow, cursor: WorkflowCursor, opts: WorkflowAdvanceOptions) {
  const { options, steps } = internalsOf(workflow);
  const { snapshot } = cursor;
  const stepIdx = locateStep(options, steps, snapshot);
  const running = isCheckpoint(snapshot);
  const plan = planOf(steps, stepIdx, snapshot, running ? undefined : opts.payload);
  const isLast = plan.remainingSteps.length <= 1;
  return {
    steps,
    stepIdx,
    isLast,
    slice: sliceOf(plan.remainingSteps, opts.slept === true),
    input: plan.resumeInput,
    options: optionsForStep(options, isLast),
    approval: running ? cursor.approval : plan.approval,
    stepResults:
      plan.approval === undefined
        ? snapshot.stepResults
        : [...snapshot.stepResults, decisionResult(plan.approval)],
  };
}

export async function advance<TO>(
  workflow: AnyWorkflow,
  cursor: WorkflowCursor,
  opts: WorkflowAdvanceOptions,
): Promise<WorkflowAdvance<TO>> {
  const { snapshot, startedAt } = cursor;
  const { steps, stepIdx, isLast, slice, input, options, stepResults, ...plan } = planStep(
    workflow,
    cursor,
    opts,
  );
  const approval = plan.approval === undefined ? {} : { approval: plan.approval };
  const { lease, saved } = capturingLease();
  const ended = await executeWorkflow<unknown, TO>(options, slice, input, {
    signal: opts.signal,
    runId: snapshot.runId,
    lease,
    completedStepId: snapshot.currentStepId,
    skipInputValidation: stepIdx >= 0,
    initialStepResults: stepResults,
    restoredState: snapshot.state,
  } as InternalRunOpts);

  const run: WorkflowRun<TO> = { ...ended, startedAt, ...approval };
  const nextCursor = (): WorkflowCursor => ({
    snapshot: saved(),
    startedAt,
    compensable: [...cursor.compensable, ...newlyCompensable(slice[0], input, ended)],
    ...approval,
  });
  if (run.status === "suspended") return { status: "suspended", cursor: nextCursor(), run };
  if (run.status === "completed" && !isLast) {
    const ran = steps.findIndex((s) => s.id === slice[0]?.id);
    return { status: "running", cursor: { ...nextCursor(), ...sleepAfter(steps, ran) } };
  }
  if (run.status !== "failed") return { status: "ended", run };
  const signal = opts.signal ?? new AbortController().signal;
  return {
    status: "ended",
    run: await failWithCompensation(run, compensables(cursor, steps), signal),
  };
}
