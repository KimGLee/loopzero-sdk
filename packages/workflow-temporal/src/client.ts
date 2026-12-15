/** `run` and `resume` of a workflow whose runs live on Temporal. */

import { randomUUID } from "node:crypto";
import {
  type Client,
  isGrpcServiceError,
  WorkflowExecutionAlreadyStartedError,
  WorkflowFailedError,
  type WorkflowHandle,
  WorkflowNotFoundError,
  WorkflowUpdateFailedError,
} from "@temporalio/client";
import { ApplicationFailure, CancelledFailure } from "@temporalio/common";
import {
  type Workflow,
  WorkflowAlreadyRunningError,
  type WorkflowOnEngine,
  WorkflowResumePayloadError,
  type WorkflowRun,
  WorkflowSnapshotNotFoundError,
} from "loopzero-sdk/workflow";
import {
  type LoopZeroWorkflowArgs,
  NOT_SUSPENDED,
  PAYLOAD_REFUSED,
  RESUME_UPDATE,
  SETTLED_UPDATE,
  type TemporalStepOptions,
} from "./protocol.js";

export interface TemporalWorkflowOptions extends TemporalStepOptions {
  readonly client: Client;
  /** The task queue of the workers that registered the workflow. */
  readonly taskQueue: string;
}

type Handle = WorkflowHandle<(args: LoopZeroWorkflowArgs) => Promise<WorkflowRun>>;

/** The run is not there to resume: it ended, or it never started. */
function isGone(err: unknown): boolean {
  if (err instanceof WorkflowNotFoundError) return true;
  return isGrpcServiceError(err) && err.code === 5;
}

function resumeError(err: unknown, runId: string): unknown {
  if (isGone(err)) return new WorkflowSnapshotNotFoundError(runId);
  if (!(err instanceof WorkflowUpdateFailedError)) return err;
  const { cause } = err;
  if (!(cause instanceof ApplicationFailure)) return err;
  if (cause.type === NOT_SUSPENDED) return new WorkflowSnapshotNotFoundError(runId);
  if (cause.type !== PAYLOAD_REFUSED) return err;
  return new WorkflowResumePayloadError(runId, String(cause.details?.[0]), cause.message, {
    cause: err,
  });
}

/** Cancel the Temporal run when `signal` aborts, while `work` is pending. */
async function cancelOnAbort<T>(
  handle: Handle,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  let cancelling: Promise<unknown> | undefined;
  const cancel = (): void => {
    cancelling = handle.cancel();
    // Awaited below; this only keeps a failure from being unhandled until then.
    cancelling.catch(() => {});
  };
  if (signal?.aborted === true) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await work();
  } finally {
    signal?.removeEventListener("abort", cancel);
    await cancelling;
  }
}

/**
 * Run `workflow` on Temporal. The workers are yours: each needs `createTemporalActivities` and the
 * workflow from `loopzero-workflow-temporal/workflows`.
 */
export function onTemporal<TInput, TOutput>(
  workflow: Workflow<TInput, TOutput>,
  options: TemporalWorkflowOptions,
): WorkflowOnEngine<TInput, TOutput> {
  const { client, taskQueue, stepTimeoutMs, heartbeatTimeoutMs } = options;
  const { name } = workflow.describe();
  const step: TemporalStepOptions = {
    ...(stepTimeoutMs !== undefined ? { stepTimeoutMs } : {}),
    ...(heartbeatTimeoutMs !== undefined ? { heartbeatTimeoutMs } : {}),
  };

  /** The run Temporal finished with, a cancelled one included. */
  const ended = async (handle: Handle): Promise<WorkflowRun<TOutput>> => {
    try {
      return (await handle.result()) as WorkflowRun<TOutput>;
    } catch (err) {
      if (!(err instanceof WorkflowFailedError && err.cause instanceof CancelledFailure)) throw err;
      const { startTime, closeTime } = await handle.describe();
      return {
        id: handle.workflowId,
        name,
        status: "cancelled",
        startedAt: startTime.getTime(),
        ...(closeTime !== undefined ? { endedAt: closeTime.getTime() } : {}),
        stepResults: [],
        error: { name: "AbortError", message: "the Temporal run was cancelled" },
      };
    }
  };

  return {
    async run(input, runOptions = {}) {
      const runId = runOptions.runId ?? randomUUID();
      const args: LoopZeroWorkflowArgs = { workflowName: name, input, step };
      let handle: Handle;
      try {
        handle = await client.workflow.start("loopzeroWorkflow", {
          taskQueue,
          workflowId: runId,
          args: [args],
        });
      } catch (err) {
        if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err;
        throw new WorkflowAlreadyRunningError(name, runId);
      }
      return cancelOnAbort(handle, runOptions.signal, async () => {
        try {
          return (await handle.executeUpdate(SETTLED_UPDATE)) as WorkflowRun<TOutput>;
        } catch (err) {
          // It ended before the question reached it, or while it was being asked.
          if (!isGone(err) && !(err instanceof WorkflowUpdateFailedError)) throw err;
          return ended(handle);
        }
      });
    },
    async resume({ runId, payload, signal }) {
      const handle: Handle = client.workflow.getHandle(runId);
      return cancelOnAbort(handle, signal, async () => {
        try {
          const args: [unknown] = [payload];
          return (await handle.executeUpdate(RESUME_UPDATE, { args })) as WorkflowRun<TOutput>;
        } catch (err) {
          if (signal?.aborted === true) return ended(handle);
          throw resumeError(err, runId);
        }
      });
    },
  };
}
