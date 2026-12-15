/** A committed workflow, one step at a time, for an engine that keeps the run itself. */

import { advance, startCursor } from "./internal/workflow/executor-cursor.js";
import type {
  WorkflowAdvance,
  WorkflowAdvanceOptions,
  WorkflowCursor,
  WorkflowResumeOptions,
  WorkflowRun,
} from "./types/workflow.js";

/**
 * The cursor of a new run, before its first step. Nothing runs and nothing is validated until
 * {@link advanceWorkflow}.
 *
 * @public
 */
export function startWorkflowCursor<TInput>(
  workflow: WorkflowResumeOptions<TInput>["workflow"],
  start: { runId: string; input: TInput },
): WorkflowCursor {
  return startCursor(workflow, start);
}

/**
 * Run the next top-level step of the run `cursor` describes, and return where it left the run. This
 * is what an adapter for a durable engine calls from one engine task: the engine stores the cursor,
 * waits for a sleep or a resume, and calls again, until `status` is `"ended"`. The workflow's own
 * `persistence` is not used.
 *
 * A step that fails ends the run, after its own `retry` policy and after `compensate` of every
 * completed step, also those before a suspend. A call that throws changed nothing the caller holds:
 * call it again with the same cursor, and the step runs again. A cursor from another workflow throws
 * `WorkflowResumeWorkflowMismatchError`, and a payload the suspended step does not take throws
 * `WorkflowResumePayloadError`.
 *
 * @public
 */
export function advanceWorkflow<TInput, TOutput>(
  workflow: { run(input: TInput): Promise<WorkflowRun<TOutput>> },
  cursor: WorkflowCursor,
  options: WorkflowAdvanceOptions = {},
): Promise<WorkflowAdvance<TOutput>> {
  return advance<TOutput>(workflow, cursor, options);
}
