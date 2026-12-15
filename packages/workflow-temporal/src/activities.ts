/** The activity that runs one step. */

import { activityInfo, cancellationSignal, heartbeat } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
  advanceWorkflow,
  startWorkflowCursor,
  type Workflow,
  type WorkflowAdvance,
  WorkflowResumePayloadError,
} from "loopzero-sdk/workflow";
import { type AdvanceArgs, type LoopZeroActivities, PAYLOAD_REFUSED } from "./protocol.js";

// biome-ignore lint/suspicious/noExplicitAny: a worker holds workflows of any input and output
export type AnyWorkflow = Workflow<any, any>;

async function advance(workflow: AnyWorkflow, args: AdvanceArgs): Promise<WorkflowAdvance> {
  const cursor =
    args.cursor ?? startWorkflowCursor(workflow, { runId: args.runId, input: args.input });
  const signal = cancellationSignal();
  let result: WorkflowAdvance;
  try {
    result = await advanceWorkflow(workflow, cursor, {
      payload: args.payload,
      slept: args.slept === true,
      signal,
    });
  } catch (err) {
    if (!(err instanceof WorkflowResumePayloadError)) throw err;
    const stepId = cursor.snapshot.currentStepId;
    throw ApplicationFailure.nonRetryable(err.message, PAYLOAD_REFUSED, stepId);
  }
  // The step was cut short by this worker's shutdown or by a cancel, not by the workflow. Temporal
  // knows which: it gives the step to another worker, or ends the run.
  if (signal.aborted && result.status === "ended" && result.run.status !== "completed") {
    throw signal.reason;
  }
  return result;
}

/**
 * The activities a Temporal worker needs to run `workflows`. Register every workflow whose runs the
 * worker's task queue carries; a run of one it does not know is retried until a worker that has it
 * takes it.
 */
export function createTemporalActivities(
  workflows: ReadonlyArray<AnyWorkflow>,
): LoopZeroActivities {
  const byName = new Map(workflows.map((workflow) => [workflow.describe().name, workflow]));
  return {
    async loopzeroAdvance(args) {
      const workflow = byName.get(args.workflowName);
      if (workflow === undefined) {
        throw new Error(
          `no workflow "${args.workflowName}" on this worker; it has: ${[...byName.keys()].join(", ")}`,
        );
      }
      const timeout = activityInfo().heartbeatTimeoutMs ?? 10_000;
      const beat = setInterval(() => heartbeat(), Math.max(1, Math.floor(timeout / 4)));
      try {
        return await advance(workflow, args);
      } finally {
        clearInterval(beat);
      }
    },
  };
}
