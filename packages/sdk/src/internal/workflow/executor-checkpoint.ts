/**
 * The snapshots a run stores while it goes: the suspend snapshot, the `durability: "step"`
 * checkpoints, and the mark a checkpoint gets when its run fails or is cancelled.
 *
 * Internal module, not part of the public API.
 */

import type {
  StepContext,
  StepResult,
  WorkflowOptions,
  WorkflowRun,
  WorkflowSnapshot,
} from "../../types/workflow.js";
import { WorkflowLeaseLostError } from "../../workflow-errors.js";
import { errToShape } from "./error-shape.js";
import { assembleRun } from "./executor-helpers.js";
import type { RunLease } from "./run-lease.js";
import { getSnapshotStoreFor } from "./snapshot-store.js";

/** What the checkpoints of one execution read: a subset of the executor's loop parameters. */
export interface CheckpointParams {
  options: WorkflowOptions;
  steps: ReadonlyArray<unknown>;
  input: unknown;
  ctx: StepContext;
  runId: string;
  startedAt: number;
  lease: RunLease;
  /** The top-level step completed before `steps[0]`; `""` at the start of the workflow. */
  completedStepId: string;
  /** The last `durability: "step"` checkpoint this execution stored, marked when the run ends badly. */
  checkpoint: { last?: WorkflowSnapshot };
}

/** `durability: "step"` — store the run before its first step, so a crash there can be recovered. */
export async function checkpointStart<TO>(
  params: CheckpointParams,
  stepResults: StepResult[],
): Promise<WorkflowRun<TO> | undefined> {
  const { options, runId, startedAt } = params;
  if (options.persistence?.durability !== "step" || params.steps.length === 0) return undefined;
  try {
    params.checkpoint.last = await saveSnapshot({
      runId,
      workflowName: options.name,
      currentStepId: params.completedStepId,
      stepResults,
      accumulatedInput: params.input,
      state: params.ctx.state,
      lease: params.lease,
      status: "running",
    });
    return undefined;
  } catch (err) {
    const error = errToShape(err);
    return assembleRun<TO>({
      runId,
      name: options.name,
      status: "failed",
      stepResults,
      startedAt,
      error,
    });
  }
}

/** `durability: "step"` — write a v3 "running" snapshot after a completed top-level step. */
export async function checkpointStep<TO>(
  params: CheckpointParams,
  step: { readonly id: string },
  stepResults: StepResult[],
  acc: unknown,
): Promise<WorkflowRun<TO> | undefined> {
  const { options, runId, startedAt } = params;
  if (options.persistence?.durability !== "step") return undefined;
  try {
    params.checkpoint.last = await saveSnapshot({
      runId,
      workflowName: options.name,
      currentStepId: step.id,
      stepResults,
      accumulatedInput: acc,
      state: params.ctx.state,
      lease: params.lease,
      status: "running",
    });
    if (options.persistence?.keepHistory === true) {
      await getSnapshotStoreFor(options).appendHistory({
        runId,
        workflowName: options.name,
        stepId: step.id,
        output: acc,
        ...(params.ctx.state !== undefined ? { state: params.ctx.state } : {}),
        at: Date.now(),
        runInput: params.input,
      });
    }
    return undefined;
  } catch (snapErr) {
    return assembleRun<TO>({
      runId,
      name: options.name,
      status: "failed",
      stepResults,
      startedAt,
      error: errToShape(snapErr),
    });
  }
}

/**
 * `durability: "step"` — a run that failed or was cancelled marks its last checkpoint so, with the
 * run's error, in place of leaving it `"running"`. The checkpoint stays resumable. Called only while
 * this worker holds the run: a lost lease writes nothing, since another worker may be continuing it.
 */
export async function recordEnd<TO>(params: CheckpointParams, run: WorkflowRun<TO>): Promise<void> {
  const last = params.checkpoint.last;
  if (last === undefined || (run.status !== "failed" && run.status !== "cancelled")) return;
  try {
    const failedStepId = run.stepResults.findLast((r) => r.status === "failed")?.stepId;
    await params.lease.save({
      ...last,
      status: run.status,
      ...(run.error !== undefined ? { error: run.error } : {}),
      ...(run.status === "failed" && failedStepId !== undefined ? { failedStepId } : {}),
      suspendedAt: Date.now(),
    });
  } catch (err) {
    // Another worker took the run while it ended: `runHeld` reports the lost lease.
    if (!(err instanceof WorkflowLeaseLostError)) throw err;
  }
}

export interface SnapshotParams {
  runId: string;
  workflowName: string;
  currentStepId: string;
  suspendedPayload?: unknown;
  stepResults: ReadonlyArray<StepResult>;
  accumulatedInput: unknown;
  /** SE29 — shared state captured at suspend. */
  state: unknown;
  lease: RunLease;
  /** Set for a `durability: "step"` checkpoint; omitted for a suspend snapshot. */
  status?: "running";
}

/** Stores the snapshot through the run's lease and returns what was stored. */
export async function saveSnapshot(p: SnapshotParams): Promise<WorkflowSnapshot> {
  const snapshot: WorkflowSnapshot = {
    _schemaVersion: p.status === "running" ? 3 : 2, // SE29 — carries `state`; v3 adds `status`
    ...(p.status !== undefined ? { status: p.status } : {}),
    runId: p.runId,
    workflowName: p.workflowName,
    currentStepId: p.currentStepId,
    suspendedPayload: p.suspendedPayload,
    stepResults: p.stepResults,
    accumulatedInput: p.accumulatedInput,
    ...(p.state !== undefined ? { state: p.state } : {}),
    suspendedAt: Date.now(),
  };
  await p.lease.save(snapshot);
  return snapshot;
}
