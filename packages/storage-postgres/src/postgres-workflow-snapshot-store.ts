import type {
  WorkflowHistoryEntry,
  WorkflowSnapshot,
  WorkflowSnapshotListing,
  WorkflowSnapshotStore,
} from "loopzero-sdk/workflow";

import { WORKFLOW_TRACK } from "./internal/family-tracks.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";

/**
 * Options for {@link PostgresWorkflowSnapshotStore}. Give exactly one of `connectionString` and
 * `pool`.
 *
 * @public
 */
export type PostgresWorkflowSnapshotStoreOptions = PostgresConnectionOptions;

function listingOf(snapshot: WorkflowSnapshot): WorkflowSnapshotListing {
  return {
    runId: snapshot.runId,
    workflowName: snapshot.workflowName,
    suspendedAt: snapshot.suspendedAt,
    status: snapshot.status ?? "suspended",
    currentStepId: snapshot.currentStepId,
  };
}

/**
 * A `WorkflowSnapshotStore` over PostgreSQL. Pass it as
 * `Workflow.create({ persistence: { backend: "store", store } })`, and a run suspended (or
 * checkpointed) in one process resumes in any other process that opens the same schema, after a
 * restart too.
 *
 * Snapshots and history entries are stored as the JSON text the SDK hands in, so a read gives back
 * exactly what was saved. Only the first history entry of a run keeps `runInput`, as in the SDK's
 * own stores. A call that cannot reach the database rejects with `PostgresStorageError`.
 *
 * @public
 */
export class PostgresWorkflowSnapshotStore
  extends PostgresStoreBase
  implements WorkflowSnapshotStore
{
  constructor(options: PostgresWorkflowSnapshotStoreOptions) {
    super("PostgresWorkflowSnapshotStore", options, [WORKFLOW_TRACK]);
  }

  async save(snapshot: WorkflowSnapshot): Promise<void> {
    await this.query(
      "writeWorkflow",
      `INSERT INTO ${this.quotedSchema}.workflow_snapshots (run_id, workflow_name, snapshot) VALUES ($1, $2, $3) ` +
        "ON CONFLICT (run_id) DO UPDATE SET workflow_name = EXCLUDED.workflow_name, snapshot = EXCLUDED.snapshot",
      [snapshot.runId, snapshot.workflowName, JSON.stringify(snapshot)],
    );
  }

  async load(runId: string): Promise<WorkflowSnapshot | undefined> {
    const rows = await this.query<{ snapshot: string }>(
      "readWorkflow",
      `SELECT snapshot FROM ${this.quotedSchema}.workflow_snapshots WHERE run_id = $1`,
      [runId],
    );
    const row = rows[0];
    return row === undefined ? undefined : (JSON.parse(row.snapshot) as WorkflowSnapshot);
  }

  async delete(runId: string): Promise<void> {
    await this.query(
      "writeWorkflow",
      `DELETE FROM ${this.quotedSchema}.workflow_snapshots WHERE run_id = $1`,
      [runId],
    );
  }

  async list(workflowName?: string): Promise<ReadonlyArray<WorkflowSnapshotListing>> {
    const rows = await this.query<{ snapshot: string }>(
      "readWorkflow",
      `SELECT snapshot FROM ${this.quotedSchema}.workflow_snapshots ` +
        "WHERE ($1::text IS NULL OR workflow_name = $1) ORDER BY run_id",
      [workflowName ?? null],
    );
    return rows.map((row) => listingOf(JSON.parse(row.snapshot) as WorkflowSnapshot));
  }

  async appendHistory(entry: WorkflowHistoryEntry): Promise<void> {
    const first = await this.query<{ found: boolean }>(
      "readWorkflow",
      `SELECT EXISTS (SELECT 1 FROM ${this.quotedSchema}.workflow_history WHERE run_id = $1) AS found`,
      [entry.runId],
    );
    const kept = first[0]?.found === true ? { ...entry, runInput: undefined } : entry;
    await this.query(
      "writeWorkflow",
      `INSERT INTO ${this.quotedSchema}.workflow_history (run_id, entry) VALUES ($1, $2)`,
      [entry.runId, JSON.stringify(kept)],
    );
  }

  async history(runId: string): Promise<ReadonlyArray<WorkflowHistoryEntry>> {
    const rows = await this.query<{ entry: string }>(
      "readWorkflow",
      `SELECT entry FROM ${this.quotedSchema}.workflow_history WHERE run_id = $1 ORDER BY seq`,
      [runId],
    );
    return rows.map((row) => JSON.parse(row.entry) as WorkflowHistoryEntry);
  }
}
