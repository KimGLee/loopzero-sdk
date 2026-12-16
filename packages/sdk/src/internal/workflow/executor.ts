/**
 * Workflow executor (ADRs D230-D248).
 *
 * Walks `steps[]` sequentially, dispatching to per-kind handlers. Handles
 * suspend (sentinel pattern; D236), single-flight (D242), abort signal
 * boundaries (D245), and snapshot persistence opt-in (D235).
 *
 * Internal module, not part of the public API.
 */

import type {
  Step,
  StepContext,
  StepResult,
  WorkflowEvent,
  WorkflowOptions,
  WorkflowRun,
  WorkflowRunOptions,
  WorkflowSnapshot,
} from "../../types/workflow.js";
import {
  WorkflowInputError,
  WorkflowLeaseLostError,
  WorkflowOutputError,
  WorkflowStateError,
} from "../../workflow-errors.js";
import { combineSignals, makeStepContext, WorkflowSuspendedSentinel } from "./ctx.js";
import { errToShape } from "./error-shape.js";
import { type Compensable, settleStep } from "./executor-compensation.js";
import {
  abortRun,
  assembleRun,
  makeStateController,
  validateWorkflowSchema,
} from "./executor-helpers.js";
import { mintRunId } from "./run-id.js";
import { acquireRunLease, type RunLease } from "./run-lease.js";
import { type AcquiredFlight, acquireSingleFlight } from "./single-flight.js";
import { getSnapshotStoreFor } from "./snapshot-store.js";
import { runAgentStep } from "./step-agent.js";
import { runBranchStep } from "./step-branch.js";
import { runDowhileStep } from "./step-dowhile.js";
import type { StepExecution } from "./step-execution.js";
import { runFnStep } from "./step-fn.js";
import { runForeachStep } from "./step-foreach.js";
import { runParallelStep } from "./step-parallel.js";
import { runSleepStep } from "./step-sleep.js";
import { startWorkflowRunSpan, startWorkflowStepSpan } from "./telemetry.js";

interface SuspendOutcome<T> {
  kind: "suspended" | "failed";
  run: WorkflowRun<T>;
}

async function handleSuspend<T>(
  err: WorkflowSuspendedSentinel,
  ctx: {
    runId: string;
    name: string;
    step: Step;
    stepResults: StepResult[];
    acc: unknown;
    options: WorkflowOptions;
    lease: RunLease;
    startedAt: number;
    stepSpan: ReturnType<typeof startWorkflowStepSpan>;
    /** SE29 — the StepContext, read for its current shared `state`. */
    stepCtx: StepContext;
  },
): Promise<SuspendOutcome<T>> {
  try {
    await saveSnapshot({
      runId: ctx.runId,
      workflowName: ctx.options.name,
      currentStepId: ctx.step.id,
      suspendedPayload: err.payload,
      stepResults: ctx.stepResults,
      accumulatedInput: ctx.acc,
      state: ctx.stepCtx.state, // SE29 — capture the shared state at suspend
      lease: ctx.lease,
    });
  } catch (snapErr) {
    ctx.stepSpan.setAttribute("step.status", "failed");
    ctx.stepSpan.end();
    return {
      kind: "failed",
      run: assembleRun<T>({
        runId: ctx.runId,
        name: ctx.name,
        status: "failed",
        stepResults: ctx.stepResults,
        startedAt: ctx.startedAt,
        error: errToShape(snapErr),
      }),
    };
  }
  ctx.stepSpan.setAttribute("step.status", "suspended");
  ctx.stepSpan.end();
  return {
    kind: "suspended",
    run: assembleRun<T>({
      runId: ctx.runId,
      name: ctx.name,
      status: "suspended",
      stepResults: [
        ...ctx.stepResults,
        {
          stepId: ctx.step.id,
          kind: ctx.step.kind,
          status: "suspended",
          attempts: 1,
          durationMs: 0,
          output: undefined,
        },
      ],
      startedAt: ctx.startedAt,
    }),
  };
}

async function runOneStep<T>(args: {
  step: Step;
  acc: unknown;
  ctx: StepContext;
  options: WorkflowOptions;
  lease: RunLease;
  stepResults: StepResult[];
  runId: string;
  name: string;
  startedAt: number;
}): Promise<{ kind: "ok"; result: StepResult } | { kind: "terminal"; run: WorkflowRun<T> }> {
  const stepSpan = startWorkflowStepSpan({
    stepId: args.step.id,
    kind: args.step.kind,
    attempt: 1,
  });
  let result: StepResult;
  try {
    // Top-level fn steps may declare `compensate`; nested ones still go through dispatchStep.
    result =
      args.step.kind === "fn"
        ? await runFnStep(args.step, args.acc, args.ctx, true)
        : await dispatchStep(args.step, args.acc, {
            ctx: args.ctx,
            options: args.options,
            prevStepResults: args.stepResults,
            dispatch: dispatchNestedStep,
          });
  } catch (err) {
    if (err instanceof WorkflowSuspendedSentinel) {
      const outcome = await handleSuspend<T>(err, { ...args, stepSpan, stepCtx: args.ctx });
      return { kind: "terminal", run: outcome.run };
    }
    result = {
      stepId: args.step.id,
      kind: args.step.kind,
      status: "failed",
      attempts: 1,
      durationMs: 0,
      error: errToShape(err),
    };
  }
  stepSpan.setAttribute("step.status", result.status);
  stepSpan.setAttribute("step.attempts", result.attempts);
  stepSpan.end();
  return { kind: "ok", result };
}

interface LoopParams {
  options: WorkflowOptions;
  steps: ReadonlyArray<Step>;
  input: unknown;
  ctx: StepContext;
  runId: string;
  startedAt: number;
  signal: AbortSignal;
  lease: RunLease;
  /** The top-level step completed before `steps[0]`; `""` at the start of the workflow. */
  completedStepId: string;
  /** M3 #62 — prior step outputs restored on resume (else resume is lossy). */
  initialStepResults?: ReadonlyArray<StepResult> | undefined;
  /** SE28 — sink for step-level stream events (top-level steps). */
  onStepEvent?: ((event: WorkflowEvent) => void) | undefined;
}

/** Emit events + branch on one step's outcome. Returns a terminal run, or the new acc. */
function handleStepOutcome<TO>(
  outcome: { kind: "ok"; result: StepResult } | { kind: "terminal"; run: WorkflowRun<TO> },
  step: Step,
  loop: { stepResults: StepResult[]; runId: string; name: string; startedAt: number },
  onStepEvent?: (event: WorkflowEvent) => void,
): { terminal: WorkflowRun<TO> } | { acc: unknown } {
  if (outcome.kind === "terminal") {
    // A snapshot-SAVE failure also returns terminal (status "failed") — only emit
    // workflow_suspended when the run actually suspended (else the consumer would
    // resume a run with no snapshot). A failed terminal has no event; read `result`.
    if (outcome.run.status === "suspended") {
      onStepEvent?.({ type: "workflow_suspended", stepId: step.id });
    }
    return { terminal: outcome.run };
  }
  loop.stepResults.push(outcome.result);
  if (outcome.result.status === "cancelled") {
    return {
      terminal: assembleRun<TO>({
        runId: loop.runId,
        name: loop.name,
        status: "cancelled",
        stepResults: loop.stepResults,
        startedAt: loop.startedAt,
        error: outcome.result.error ?? { name: "AbortError", message: "Aborted" },
      }),
    };
  }
  if (outcome.result.status === "failed") {
    onStepEvent?.({
      type: "step_failed",
      stepId: step.id,
      error: outcome.result.error ?? { name: "WorkflowStepError", message: "step failed" },
    });
    return {
      terminal: assembleRun<TO>({
        runId: loop.runId,
        name: loop.name,
        status: "failed",
        stepResults: loop.stepResults,
        startedAt: loop.startedAt,
        error: outcome.result.error,
      }),
    };
  }
  onStepEvent?.({ type: "step_completed", stepId: step.id, output: outcome.result.output });
  return { acc: outcome.result.output };
}

/** `durability: "step"` — store the run before its first step, so a crash there can be recovered. */
async function checkpointStart<TO>(
  params: LoopParams,
  stepResults: StepResult[],
): Promise<WorkflowRun<TO> | undefined> {
  const { options, runId, startedAt } = params;
  if (options.persistence?.durability !== "step" || params.steps.length === 0) return undefined;
  try {
    await saveSnapshot({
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
async function checkpointStep<TO>(
  params: LoopParams,
  step: Step,
  stepResults: StepResult[],
  acc: unknown,
): Promise<WorkflowRun<TO> | undefined> {
  const { options, runId, startedAt } = params;
  if (options.persistence?.durability !== "step") return undefined;
  try {
    await saveSnapshot({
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

/** A completed run leaves no checkpoint behind. */
async function clearCheckpoint(options: WorkflowOptions, lease: RunLease): Promise<void> {
  if (options.persistence?.durability !== "step") return;
  await lease.deleteSnapshot();
}

/** Terminal path: validate the output schema, clear the checkpoint, assemble the run. */
async function finishRun<TO>(
  params: LoopParams,
  stepResults: StepResult[],
  acc: unknown,
): Promise<WorkflowRun<TO>> {
  const { options, runId, startedAt, onStepEvent } = params;
  // SE27 — validate the whole-workflow output only on the terminal completed path.
  const outputIssues = validateWorkflowSchema(options.outputSchema, acc);
  if (outputIssues !== undefined) {
    return assembleRun<TO>({
      runId,
      name: options.name,
      status: "failed",
      stepResults,
      startedAt,
      error: errToShape(new WorkflowOutputError(options.name, outputIssues)),
    });
  }
  try {
    await clearCheckpoint(options, params.lease);
  } catch (err) {
    if (!(err instanceof WorkflowLeaseLostError)) throw err;
    return assembleRun<TO>({
      runId,
      name: options.name,
      status: "failed",
      stepResults,
      startedAt,
      error: errToShape(err),
    });
  }
  onStepEvent?.({ type: "workflow_completed" });
  return assembleRun<TO>({
    runId,
    name: options.name,
    status: "completed",
    output: acc as TO,
    stepResults,
    startedAt,
  });
}

/** A failed step may be undone only while this worker holds the run: another may be continuing it. */
async function confirmBeforeCompensating(
  outcome: { kind: "ok"; result: StepResult } | { kind: "terminal" },
  lease: RunLease,
): Promise<void> {
  if (outcome.kind === "ok" && outcome.result.status === "failed") await lease.confirm();
}

async function runStepsLoop<TO>(params: LoopParams): Promise<WorkflowRun<TO>> {
  const { options, steps, ctx, runId, startedAt, signal, onStepEvent } = params;
  // M3 #62 — seed with prior step outputs so a resumed workflow is not lossy.
  const stepResults: StepResult[] = [...(params.initialStepResults ?? [])];
  const loop = { stepResults, runId, name: options.name, startedAt };
  let acc: unknown = params.input;
  const done: Compensable[] = [];
  for (const step of steps) {
    if (signal.aborted) return abortRun<TO>(options.name, runId, startedAt, stepResults, signal);
    onStepEvent?.({ type: "step_started", stepId: step.id });
    const outcome = await runOneStep<TO>({
      step,
      acc,
      ctx,
      options,
      lease: params.lease,
      stepResults,
      runId,
      name: options.name,
      startedAt,
    });
    await confirmBeforeCompensating(outcome, params.lease);
    const handled = await settleStep<TO>(handleStepOutcome<TO>(outcome, step, loop, onStepEvent), {
      outcome,
      step,
      input: acc,
      done,
      signal,
      ...(onStepEvent !== undefined ? { onStepEvent } : {}),
    });
    if ("terminal" in handled) return handled.terminal;
    acc = handled.acc;
    const failed = await checkpointStep<TO>(params, step, stepResults, acc);
    if (failed !== undefined) return failed;
  }
  return finishRun<TO>(params, stepResults, acc);
}

/** M3 #62 — internal-only resume seam: prior step outputs are NOT on the public
 * WorkflowRunOptions (a consumer must not inject fabricated results into a fresh run);
 * resumeWorkflow sets them via this cast. */
export type InternalRunOpts = WorkflowRunOptions & {
  readonly initialStepResults?: ReadonlyArray<StepResult>;
  /** SE28 — internal step-event sink threaded by `Workflow.stream()`. */
  readonly onStepEvent?: (event: WorkflowEvent) => void;
  /** SE29 — shared state restored from a snapshot on resume. */
  readonly restoredState?: unknown;
  /** A lease the caller already holds (resume takes it before reading the snapshot). */
  readonly lease?: RunLease;
  /** The top-level step completed before the first of `steps`. */
  readonly completedStepId?: string;
  /** `rerunFrom` — the input is a stored intermediate output, not the workflow's input. */
  readonly skipInputValidation?: boolean;
};

function validateEntryInput(options: WorkflowOptions, input: unknown, skip: boolean | undefined) {
  return skip === true ? undefined : validateWorkflowSchema(options.inputSchema, input);
}

/** The process-wide lock and the store's lease of one run; neither stays taken when one is refused. */
async function takeRun(
  options: WorkflowOptions,
  runId: string,
  held: RunLease | undefined,
): Promise<{ flight: AcquiredFlight; lease: RunLease }> {
  const flight = acquireSingleFlight(options.workflowId ?? "wf-anon", runId, options.name);
  try {
    return { flight, lease: held ?? (await acquireRunLease(options, runId)) };
  } catch (err) {
    flight.release();
    throw err;
  }
}

/** SE27/SE29 — why the run cannot start: its input or its seeded state does not match the schema. */
function entryError(
  options: WorkflowOptions,
  input: unknown,
  state: unknown,
  skipInput: boolean | undefined,
): WorkflowInputError | WorkflowStateError | undefined {
  const inputIssues = validateEntryInput(options, input, skipInput);
  if (inputIssues !== undefined) return new WorkflowInputError(options.name, inputIssues);
  const stateIssues =
    state !== undefined ? validateWorkflowSchema(options.stateSchema, state) : undefined;
  if (stateIssues !== undefined) return new WorkflowStateError(options.name, stateIssues);
  return undefined;
}

/** Validate what the run starts with, store it, and run its steps. */
async function runHeld<TO>(
  base: Omit<LoopParams, "ctx" | "completedStepId">,
  internal: InternalRunOpts | undefined,
): Promise<WorkflowRun<TO>> {
  const { options, runId, startedAt, lease } = base;
  // SE29 — seed shared state from the resume snapshot (if any) else initialState.
  const state = internal?.restoredState ?? options.initialState;
  const invalid = entryError(options, base.input, state, internal?.skipInputValidation);
  if (invalid !== undefined) {
    return assembleRun<TO>({
      runId,
      name: options.name,
      status: "failed",
      stepResults: [],
      startedAt,
      error: errToShape(invalid),
    });
  }
  const params: LoopParams = {
    ...base,
    ctx: makeStepContext(runId, base.signal, makeStateController(options, state)),
    completedStepId: internal?.completedStepId ?? "",
  };
  const unsaved = await checkpointStart<TO>(params, [...(base.initialStepResults ?? [])]);
  const run = unsaved ?? (await runStepsLoop<TO>(params));
  if (!lease.lost) return run;
  return { ...run, status: "failed", error: errToShape(new WorkflowLeaseLostError(runId)) };
}

export async function executeWorkflow<TInput, TOutput>(
  options: WorkflowOptions,
  steps: ReadonlyArray<Step>,
  input: TInput,
  runOpts?: WorkflowRunOptions,
): Promise<WorkflowRun<TOutput>> {
  const runId = runOpts?.runId ?? mintRunId();
  const internal = runOpts as InternalRunOpts | undefined;
  const { flight, lease } = await takeRun(options, runId, internal?.lease);
  const startedAt = Date.now();
  const signal = combineSignals(runOpts?.signal, flight.signal, lease.signal);
  const runSpan = startWorkflowRunSpan({ workflowName: options.name, runId });
  try {
    if (signal.aborted) {
      runSpan.setAttribute("workflow.status", "cancelled");
      return abortRun<TOutput>(options.name, runId, startedAt, [], signal);
    }
    return await runHeld<TOutput>(
      {
        options,
        steps,
        input,
        runId,
        startedAt,
        signal,
        lease,
        initialStepResults: internal?.initialStepResults,
        onStepEvent: internal?.onStepEvent,
      },
      internal,
    );
  } finally {
    runSpan.end();
    await lease.release();
    flight.release();
  }
}

/**
 * Dispatch single step to the right handler. Exhaustive over `step.kind`.
 */
/**
 * Runs a step that a composite step (parallel, branch, foreach, dowhile) holds, in its own
 * `workflow.step.<id>` span. Only the top-level steps had one, so a trace showed nothing of what
 * ran inside them.
 */
async function dispatchNestedStep(
  step: Step,
  input: unknown,
  exec: StepExecution,
): Promise<StepResult> {
  const span = startWorkflowStepSpan({ stepId: step.id, kind: step.kind, attempt: 1 });
  try {
    const result = await dispatchStep(step, input, { ...exec, dispatch: dispatchNestedStep });
    span.setAttribute("step.status", result.status);
    span.setAttribute("step.attempts", result.attempts);
    return result;
  } catch (err) {
    span.setAttribute("step.status", "failed");
    throw err;
  } finally {
    span.end();
  }
}

export async function dispatchStep(
  step: Step,
  input: unknown,
  exec: StepExecution,
): Promise<StepResult> {
  const { ctx } = exec;
  switch (step.kind) {
    case "fn":
      return runFnStep(step, input, ctx);
    case "agent":
      return runAgentStep(step, input, ctx);
    case "parallel":
      return runParallelStep(step, input, exec);
    case "branch":
      return runBranchStep(step, input, exec);
    case "foreach":
      return runForeachStep(step, input, exec);
    case "dowhile":
      return runDowhileStep(step, input, exec);
    case "sleep":
      return runSleepStep(step, input, ctx);
    case "suspend":
      // Standalone suspend: throw sentinel so executor catches.
      throw new WorkflowSuspendedSentinel(undefined);
    default: {
      const _exhaustive: never = step;
      throw new Error(`Unknown step kind: ${(_exhaustive as Step).kind}`);
    }
  }
}

interface SnapshotParams {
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

async function saveSnapshot(p: SnapshotParams): Promise<void> {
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
}
