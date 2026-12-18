import type {
  WorkflowHistoryEntry,
  WorkflowRunLeases,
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
    ...(snapshot.failedStepId !== undefined ? { failedStepId: snapshot.failedStepId } : {}),
    ...(snapshot.error !== undefined ? { error: snapshot.error } : {}),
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
 * own stores. With `durability: "step"`, `leases` keeps each run with one worker at a time, on the
 * database's clock, so `Workflow.recover()` in any process continues the runs of one that died. A
 * call that cannot reach the database rejects with `PostgresStorageError`.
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

  readonly leases: WorkflowRunLeases = {
    claim: async (runId, token, leaseMs) =>
      this.touched(
        `INSERT INTO ${this.quotedSchema}.workflow_leases AS held (run_id, token, held_until) ` +
          "VALUES ($1, $2, clock_timestamp() + $3 * interval '1 millisecond') " +
          "ON CONFLICT (run_id) DO UPDATE SET token = EXCLUDED.token, held_until = EXCLUDED.held_until " +
          "WHERE held.held_until <= clock_timestamp() RETURNING run_id",
        [runId, token, leaseMs],
      ),
    renew: async (runId, token, leaseMs) =>
      this.touched(
        `UPDATE ${this.quotedSchema}.workflow_leases SET held_until = clock_timestamp() + $3 * interval '1 millisecond' ` +
          "WHERE run_id = $1 AND token = $2 AND held_until > clock_timestamp() RETURNING run_id",
        [runId, token, leaseMs],
      ),
    release: async (runId, token) => {
      await this.query(
        "writeWorkflow",
        `DELETE FROM ${this.quotedSchema}.workflow_leases WHERE run_id = $1 AND token = $2`,
        [runId, token],
      );
    },
    save: async (snapshot, token) =>
      this.touched(
        `WITH held AS (${this.heldRow()}) ` +
          `INSERT INTO ${this.quotedSchema}.workflow_snapshots (run_id, workflow_name, snapshot) SELECT run_id, $3, $4 FROM held ` +
          "ON CONFLICT (run_id) DO UPDATE SET workflow_name = EXCLUDED.workflow_name, snapshot = EXCLUDED.snapshot RETURNING run_id",
        [snapshot.runId, token, snapshot.workflowName, JSON.stringify(snapshot)],
      ),
    delete: async (runId, token) =>
      this.touched(
        `WITH held AS (${this.heldRow()}), gone AS ` +
          `(DELETE FROM ${this.quotedSchema}.workflow_snapshots WHERE run_id IN (SELECT run_id FROM held)) ` +
          "SELECT run_id FROM held",
        [runId, token],
      ),
    expired: async (runIds) => {
      const rows = await this.query<{ run_id: string }>(
        "readWorkflow",
        `SELECT run_id FROM ${this.quotedSchema}.workflow_leases WHERE run_id = ANY($1) AND held_until <= clock_timestamp() ORDER BY held_until`,
        [runIds],
      );
      return rows.map((row) => row.run_id);
    },
  };

  /** The lease `$2` holds on run `$1`, locked so no claim can take it until the statement ends. */
  private heldRow(): string {
    return `SELECT run_id FROM ${this.quotedSchema}.workflow_leases WHERE run_id = $1 AND token = $2 AND held_until > clock_timestamp() FOR UPDATE`;
  }

  private async touched(text: string, values: unknown[]): Promise<boolean> {
    return (await this.query("writeWorkflow", text, values)).length > 0;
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
