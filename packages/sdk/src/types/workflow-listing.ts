/**
 * What a workflow store reports about its runs: where each stands, why a failed one ended, and the
 * checkpoints it kept. Split from `workflow.ts`, which re-exports every name here, so importers keep
 * one path. Nothing here imports from `workflow.ts`.
 *
 * @public
 */

/** Where a stored run stands; see `WorkflowSnapshot.status`. @public */
export type WorkflowSnapshotStatus = "suspended" | "running" | "failed" | "cancelled";

/** One run as `WorkflowSnapshotStore.list` reports it. @public */
export interface WorkflowSnapshotListing {
  runId: string;
  workflowName: string;
  suspendedAt: number;
  status: WorkflowSnapshotStatus;
  currentStepId: string;
  /**
   * On a `"failed"` run: the step that threw. `currentStepId` is the last step that completed, so
   * this is the one to report. A custom store copies it from the snapshot.
   */
  failedStepId?: string;
  /** On a `"failed"` or `"cancelled"` run: why it ended. A custom store copies it from the snapshot. */
  error?: { readonly name: string; readonly message: string };
}

/**
 * One checkpoint as a `WorkflowSnapshotStore` keeps it (`durability: "step"` with
 * `keepHistory`). Only the first entry of a run carries `runInput`. @public
 */
export interface WorkflowHistoryEntry {
  runId: string;
  workflowName: string;
  stepId: string;
  output: unknown;
  state?: unknown;
  at: number;
  runInput?: unknown;
}
