import {
  EVAL_TRACK,
  MEMORY_TRACK,
  MEMORY_VECTOR_TRACK,
  TASK_TRACK,
  USAGE_TRACK,
  WORKFLOW_TRACK,
} from "./family-tracks.js";
import { type MigrationTrack, SESSION_TRACK } from "./migrations.js";

/** One table as a backup copies it: the columns it carries, and the key it pages by. */
export interface BackupTable {
  readonly name: string;
  /** Every stored column, in insert order. Generated columns are left out and rebuilt on restore. */
  readonly columns: readonly string[];
  /** The primary key, the order rows are written and read in. */
  readonly key: readonly string[];
  /** Set when `key` is a `BIGSERIAL`, whose sequence a restore moves past the restored rows. */
  readonly serial?: string;
}

/** A family and its tables, in the order a restore must load them (foreign keys point backwards). */
export interface BackupFamily {
  readonly track: MigrationTrack;
  readonly tables: readonly BackupTable[];
}

/** Every family this release can back up and restore. The order is the load order. */
export const BACKUP_FAMILIES: readonly BackupFamily[] = [
  {
    track: SESSION_TRACK,
    tables: [
      {
        name: "session_records",
        columns: ["seq", "agent_id", "record"],
        key: ["seq"],
        serial: "seq",
      },
      { name: "session_owners", columns: ["agent_id", "owner_id"], key: ["agent_id"] },
    ],
  },
  {
    track: MEMORY_TRACK,
    tables: [
      {
        name: "memory_facts",
        columns: [
          "seq",
          "fact_id",
          "user_id",
          "agent_id",
          "session_id",
          "tenant_id",
          "tags",
          "metadata",
          "content",
          "created_at",
        ],
        key: ["seq"],
        serial: "seq",
      },
    ],
  },
  {
    track: MEMORY_VECTOR_TRACK,
    tables: [
      {
        name: "memory_embeddings",
        columns: ["fact_id", "model", "dimension", "embedding"],
        key: ["fact_id", "model"],
      },
    ],
  },
  {
    track: USAGE_TRACK,
    tables: [
      {
        name: "usage_records",
        columns: [
          "seq",
          "run_id",
          "agent_id",
          "model",
          "status",
          "recorded_at",
          "input_tokens",
          "output_tokens",
          "total_tokens",
          "cost_usd",
          "record",
        ],
        key: ["seq"],
        serial: "seq",
      },
    ],
  },
  {
    track: TASK_TRACK,
    tables: [
      {
        name: "tasks",
        columns: ["task_id", "kind", "state", "submitted_at", "terminal_at", "handle"],
        key: ["task_id"],
      },
    ],
  },
  {
    track: WORKFLOW_TRACK,
    tables: [
      {
        name: "workflow_snapshots",
        columns: ["run_id", "workflow_name", "snapshot"],
        key: ["run_id"],
      },
      {
        name: "workflow_history",
        columns: ["seq", "run_id", "entry"],
        key: ["seq"],
        serial: "seq",
      },
    ],
  },
  {
    track: EVAL_TRACK,
    tables: [
      {
        name: "eval_datasets",
        columns: ["dataset", "version", "record"],
        key: ["dataset", "version"],
      },
      {
        name: "eval_experiments",
        columns: ["experiment_id", "name", "dataset", "started_at", "record"],
        key: ["experiment_id"],
      },
      {
        name: "eval_rows",
        columns: ["experiment_id", "row_index", "failed", "record"],
        key: ["experiment_id", "row_index"],
      },
    ],
  },
];

/** The marker on a backup's first line. */
export const BACKUP_FORMAT = "loopzero-storage-postgres-backup";
/** The version of the file layout itself, independent of the families' schema versions. */
export const BACKUP_FORMAT_VERSION = 1;
