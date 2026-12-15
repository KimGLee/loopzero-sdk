/**
 * What the client, the Temporal workflow and the activity say to each other. Types and constants
 * only: the Temporal sandbox bundles this file.
 */

import type { WorkflowAdvance, WorkflowCursor } from "loopzero-sdk/workflow";

/** How Temporal runs each step. Durations are in milliseconds. */
export interface TemporalStepOptions {
  /** The longest a step may take, retries of its own policy included. Default one hour. */
  readonly stepTimeoutMs?: number;
  /**
   * How long a worker may be silent before its step goes to another one, and how long a cancel takes
   * to reach a running step. Default 10000.
   */
  readonly heartbeatTimeoutMs?: number;
}

export interface LoopZeroWorkflowArgs {
  readonly workflowName: string;
  readonly input: unknown;
  readonly step: TemporalStepOptions;
}

export interface AdvanceArgs {
  readonly workflowName: string;
  readonly runId: string;
  /** Read only when there is no cursor yet. */
  readonly input: unknown;
  readonly cursor?: WorkflowCursor;
  readonly payload?: unknown;
  readonly slept?: boolean;
}

export interface LoopZeroActivities {
  loopzeroAdvance(args: AdvanceArgs): Promise<WorkflowAdvance>;
}

/** Waits until the run suspends or ends, and answers with it. */
export const SETTLED_UPDATE = "loopzeroSettled";
/** Resumes a suspended run, and answers with the run once it suspends again or ends. */
export const RESUME_UPDATE = "loopzeroResume";

/** `ApplicationFailure.type` of a resume the run refused and stays suspended after. */
export const PAYLOAD_REFUSED = "LoopZeroResumePayloadRefused";
/** `ApplicationFailure.type` of a resume of a run that is not suspended. */
export const NOT_SUSPENDED = "LoopZeroRunNotSuspended";
