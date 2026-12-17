/**
 * `Workflow.resume()` and `Workflow.recover()` — continue a stored run.
 *
 * Internal module, not part of the public API.
 */

import { z } from "zod";
import { ConfigurationError, LoopZeroAgentError } from "../../errors.js";
import type {
  Step,
  StepResult,
  WorkflowApprovalOutcome,
  WorkflowOptions,
  WorkflowRecoverOptions,
  WorkflowRecovery,
  WorkflowResumeOptions,
  WorkflowRun,
  WorkflowSnapshot,
} from "../../types/workflow.js";
import {
  WorkflowAlreadyRunningError,
  WorkflowResumePayloadError,
  WorkflowResumeStepNotFoundError,
  WorkflowResumeWorkflowMismatchError,
  WorkflowSnapshotNotFoundError,
} from "../../workflow-errors.js";
import { executeWorkflow, type InternalRunOpts } from "./executor.js";
import { acquireRunLease, type RunLease, runLeasesOf } from "./run-lease.js";
import { getSnapshotStoreFor } from "./snapshot-store.js";

const ApprovalDecisionSchema = z.object({ approved: z.boolean() });

interface ResumePlan {
  resumeInput: unknown;
  remainingSteps: ReadonlyArray<Step>;
  /** Set when the suspend step is a `decision: "approved"` step: the decision the payload carries. */
  approval?: WorkflowApprovalOutcome;
}

/** The decision a payload carries for a `decision: "approved"` step; typed error when it carries none. */
function readDecision(runId: string, stepId: string, payload: unknown): WorkflowApprovalOutcome {
  const parsed = ApprovalDecisionSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WorkflowResumePayloadError(
      runId,
      stepId,
      "the step takes a decision, so the payload must be { approved: boolean }",
      { cause: parsed.error },
    );
  }
  return { stepId, approved: parsed.data.approved };
}

/**
 * Whether `snapshot` is a `durability: "step"` checkpoint (`currentStepId` is the last completed
 * step), live or left by a run that failed or was cancelled, rather than a suspend snapshot.
 */
export function isCheckpoint(snapshot: WorkflowSnapshot): boolean {
  return snapshot.status !== undefined && snapshot.status !== "suspended";
}

/**
 * Validate the resume payload against the suspend step and pick the resume input and steps. A
 * `decision: "approved"` step treats the payload as a decision: the run continues with the value held
 * before the approval, or ends with it when refused. Otherwise the payload (if any) is the next value.
 */
export function planResume(
  steps: ReadonlyArray<Step>,
  stepIdx: number,
  snapshot: WorkflowSnapshot,
  payload: unknown,
): ResumePlan {
  const suspendStep = steps[stepIdx];
  const after = steps.slice(stepIdx + 1);
  // A "running" checkpoint on a suspend step was written once that step had its payload.
  if (suspendStep?.kind !== "suspend" || isCheckpoint(snapshot)) {
    return {
      resumeInput: payload !== undefined ? payload : snapshot.accumulatedInput,
      remainingSteps: after,
    };
  }
  if (suspendStep.decision === "approved") {
    const approval = readDecision(snapshot.runId, suspendStep.id, payload);
    return {
      resumeInput: snapshot.accumulatedInput,
      remainingSteps: approval.approved ? after : [],
      approval,
    };
  }
  suspendStep.payloadSchema?.parse(payload);
  return {
    resumeInput: payload !== undefined ? payload : snapshot.accumulatedInput,
    remainingSteps: after,
  };
}

/** The completed result of a decision step, kept in `stepResults` so every decision of a run stays visible. */
export function decisionResult(approval: WorkflowApprovalOutcome): StepResult {
  return {
    stepId: approval.stepId,
    kind: "suspend",
    status: "completed",
    attempts: 1,
    durationMs: 0,
    output: { approved: approval.approved },
  };
}

/**
 * The index of the step `snapshot` stopped at, `-1` before the first one. Throws when the snapshot is
 * of another workflow, or of a version of this one that had a step it no longer has.
 */
export function locateStep(
  options: WorkflowOptions,
  steps: ReadonlyArray<Step>,
  snapshot: WorkflowSnapshot,
): number {
  // Checked before the step lookup and before anything is written: a run id from another workflow is
  // refused and its snapshot stays for the workflow that wrote it.
  if (snapshot.workflowName !== options.name) {
    throw new WorkflowResumeWorkflowMismatchError(
      snapshot.runId,
      snapshot.workflowName,
      options.name,
    );
  }
  // Stored before its first step completed: everything is still to run.
  if (isCheckpoint(snapshot) && snapshot.currentStepId === "") return -1;
  // EC-8: verify the currentStepId exists in the supplied workflow.
  const stepIdx = steps.findIndex((s) => s.id === snapshot.currentStepId);
  if (stepIdx < 0) {
    throw new WorkflowResumeStepNotFoundError(snapshot.currentStepId, snapshot.workflowName);
  }
  return stepIdx;
}

/** The options and steps behind a committed workflow. */
export function internalsOf(workflow: WorkflowResumeOptions["workflow"]): {
  options: WorkflowOptions;
  steps: ReadonlyArray<Step>;
} {
  const { __options: options, __steps: steps } = workflow as {
    __options?: WorkflowOptions;
    __steps?: ReadonlyArray<Step>;
  };
  if (options === undefined || steps === undefined) {
    throw new Error("expected a workflow from Workflow.create().commit()");
  }
  return { options, steps };
}

export async function resumeWorkflow<TO>(opts: WorkflowResumeOptions): Promise<WorkflowRun<TO>> {
  const { options, steps } = internalsOf(opts.workflow);
  // Taken before the snapshot is read: the worker that held the run may have moved it on since.
  const lease = await acquireRunLease(options, opts.runId);
  try {
    return await resumeHeld<TO>(options, steps, opts, lease);
  } finally {
    await lease.release();
  }
}

async function resumeHeld<TO>(
  options: WorkflowOptions,
  steps: ReadonlyArray<Step>,
  opts: WorkflowResumeOptions,
  lease: RunLease,
): Promise<WorkflowRun<TO>> {
  const snapshot = await getSnapshotStoreFor(options).load(opts.runId);
  if (snapshot === undefined) throw new WorkflowSnapshotNotFoundError(opts.runId);
  const stepIdx = locateStep(options, steps, snapshot);
  const { resumeInput, remainingSteps, approval } = planResume(
    steps,
    stepIdx,
    snapshot,
    opts.payload,
  );

  // Drop the snapshot once we begin (single-shot semantics). Under step durability it stays: it is
  // the crash record until the run's first checkpoint replaces it or the run completes, and a resume
  // of a run that is live here must not delete it before the single-flight lock rejects the call.
  if (options.persistence?.durability !== "step") await lease.deleteSnapshot();

  const run = await executeWorkflow<unknown, TO>(options, remainingSteps, resumeInput, {
    signal: opts.signal,
    runId: opts.runId,
    lease,
    completedStepId: snapshot.currentStepId,
    // The stored value is the input of a later step unless nothing has completed yet.
    skipInputValidation: stepIdx >= 0,
    // M3 #62 — restore prior step outputs so the resumed run is not lossy (internal seam).
    initialStepResults:
      approval === undefined
        ? snapshot.stepResults
        : [...snapshot.stepResults, decisionResult(approval)],
    // SE29 — restore shared state (v2 snapshot). A v1 snapshot has no `state` →
    // executeWorkflow falls back to `options.initialState`.
    ...(snapshot.state !== undefined ? { restoredState: snapshot.state } : {}),
  } as InternalRunOpts);
  return approval === undefined ? run : { ...run, approval };
}

/** Continue one abandoned run; `undefined` when another worker took it first. */
async function recoverRun<TO>(
  opts: WorkflowResumeOptions,
): Promise<WorkflowRecovery<TO> | undefined> {
  const { runId } = opts;
  try {
    return { runId, run: await resumeWorkflow<TO>(opts) };
  } catch (err) {
    // The other worker may still hold the run, or have finished it already.
    if (err instanceof WorkflowAlreadyRunningError) return undefined;
    if (err instanceof WorkflowSnapshotNotFoundError) return undefined;
    if (!(err instanceof LoopZeroAgentError)) throw err;
    return { runId, error: err };
  }
}

/** Continue, one after another, the runs of this workflow whose worker died holding them. */
export async function recoverWorkflow<TO>(
  workflow: WorkflowResumeOptions["workflow"],
  options: WorkflowOptions,
  opts: WorkflowRecoverOptions,
): Promise<ReadonlyArray<WorkflowRecovery<TO>>> {
  const leases = runLeasesOf(options);
  if (leases === undefined) {
    throw new ConfigurationError(
      `Workflow "${options.name}" cannot recover runs: it needs persistence.durability "step" and a store with leases (backend "memory", or "store" with one that has them)`,
      { code: "workflow_recover_unsupported" },
    );
  }
  const stored = await getSnapshotStoreFor(options).list(options.name);
  const running = stored.filter((s) => s.status === "running").map((s) => s.runId);
  const recovered: WorkflowRecovery<TO>[] = [];
  for (const runId of await leases.expired(running)) {
    if (opts.signal?.aborted === true) break;
    const recovery = await recoverRun<TO>({ workflow, runId, signal: opts.signal });
    if (recovery !== undefined) recovered.push(recovery);
  }
  return recovered;
}
