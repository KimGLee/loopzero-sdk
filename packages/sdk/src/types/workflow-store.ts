/**
 * The store a workflow keeps its snapshots and checkpoint history in, and what it reports about
 * them. Split from `workflow.ts`, which re-exports every name here, so importers keep one path.
 *
 * @public
 */

import type { WorkflowSnapshot, WorkflowSnapshotStatus } from "./workflow.js";

/** One run as {@link WorkflowSnapshotStore.list} reports it. @public */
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
 * One checkpoint as a {@link WorkflowSnapshotStore} keeps it (`durability: "step"` with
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

/**
 * Where a workflow keeps its snapshots and checkpoint history, for `persistence.backend: "store"`.
 * Every value handed in is JSON-serializable; a store must give back what it was given (a
 * round-trip through `JSON.stringify` and `JSON.parse` is enough). `loopzero-storage-postgres`
 * ships one over PostgreSQL. @public
 */
export interface WorkflowSnapshotStore {
  /** Writes the run's snapshot, replacing any earlier one of the same `runId`. */
  save(snapshot: WorkflowSnapshot): Promise<void>;
  load(runId: string): Promise<WorkflowSnapshot | undefined>;
  delete(runId: string): Promise<void>;
  /** The runs with a snapshot, of one workflow when `workflowName` is given. */
  list(workflowName?: string): Promise<ReadonlyArray<WorkflowSnapshotListing>>;
  /** Appends a checkpoint to the run's history; later mutation of `entry` must not change it. */
  appendHistory(entry: WorkflowHistoryEntry): Promise<void>;
  /** The run's checkpoints, oldest first; empty when none. */
  history(runId: string): Promise<ReadonlyArray<WorkflowHistoryEntry>>;
  /** Present when the store can hold a run for one worker at a time. */
  readonly leases?: WorkflowRunLeases;
}

/**
 * One holder per run, across every process that shares the store. A lease belongs to the `token` that
 * claimed it until it ends; measure its end on one clock, the database's where there is one. A write
 * with a token that does not hold the run, because its lease ended or another worker took it, changes
 * nothing and answers `false`. Every call is atomic. @public
 */
export interface WorkflowRunLeases {
  /** Hold the run for `leaseMs`; `false` while another token's lease has not ended. */
  claim(runId: string, token: string, leaseMs: number): Promise<boolean>;
  /** Hold it for `leaseMs` more from now. */
  renew(runId: string, token: string, leaseMs: number): Promise<boolean>;
  /** Give the run up. Nothing happens when `token` does not hold it. */
  release(runId: string, token: string): Promise<void>;
  /** `WorkflowSnapshotStore.save`, only while `token` holds the run. */
  save(snapshot: WorkflowSnapshot, token: string): Promise<boolean>;
  /** `WorkflowSnapshotStore.delete`, only while `token` holds the run. */
  delete(runId: string, token: string): Promise<boolean>;
  /** Which of `runIds` have a lease that ended without being released: their worker died. */
  expired(runIds: ReadonlyArray<string>): Promise<ReadonlyArray<string>>;
}
