import { PostgresSchemaDriftError, PostgresSchemaTooNewError } from "../errors.js";
import { advisoryLockKey } from "./lock-key.js";
import type { PostgresQueryable } from "./pool.js";

/**
 * One forward step of the schema. `version` numbers are dense from 1 and never reused: a shipped
 * migration is never edited, a change is a new version. `name` is recorded next to the version so
 * an edited or foreign migration is caught as drift instead of silently skipped.
 */
export interface SchemaMigration {
  readonly version: number;
  readonly name: string;
  /** DDL statements, given the already-quoted schema name. Run in order, in one transaction. */
  statements(quotedSchema: string): readonly string[];
}

/** Every migration this release ships, in version order. */
export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
  {
    version: 1,
    name: "session_records",
    // `record` is TEXT, not JSONB: JSONB reorders keys and drops duplicates, and a session store
    // must hand back exactly the record it was given. `seq` is the append order, as the SQLite
    // store's autoincrement is.
    statements: (s) => [
      `CREATE TABLE ${s}.session_records (seq BIGSERIAL PRIMARY KEY, agent_id TEXT NOT NULL, record TEXT NOT NULL)`,
      `CREATE INDEX session_records_agent_seq ON ${s}.session_records (agent_id, seq)`,
    ],
  },
  {
    version: 2,
    name: "session_owners",
    // One owner per session, replaced on transfer. Kept apart from the records, which are
    // append-only: a transfer must not rewrite history.
    statements: (s) => [
      `CREATE TABLE ${s}.session_owners (agent_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL)`,
    ],
  },
];

/** The highest schema version this release can read and write. */
export const SUPPORTED_SCHEMA_VERSION = SCHEMA_MIGRATIONS.reduce(
  (max, m) => Math.max(max, m.version),
  0,
);

/**
 * One storage family's migrations and the table that records which of them ran.
 *
 * Each family versions on its own, so a deployment that keeps only sessions never needs the tables
 * (or the extensions) of memory, and adding a family later never renumbers another's history.
 */
export interface MigrationTrack {
  /** The family name, carried on the schema errors so an operator knows which ledger refused. */
  readonly family: string;
  /** The ledger table inside the schema. Sessions keep the original `schema_migrations`. */
  readonly ledgerTable: string;
  readonly migrations: readonly SchemaMigration[];
}

/** The session family: the first track this package shipped, with its original ledger name. */
export const SESSION_TRACK: MigrationTrack = {
  family: "sessions",
  ledgerTable: "schema_migrations",
  migrations: SCHEMA_MIGRATIONS,
};

/** The highest version a track ships. */
export function trackVersion(track: MigrationTrack): number {
  return track.migrations.reduce((max, m) => Math.max(max, m.version), 0);
}

/** What {@link applyMigrations} did. */
export interface MigrationOutcome {
  readonly previousVersion: number;
  readonly currentVersion: number;
  readonly applied: readonly number[];
}

/**
 * Bring one family of `schemaName` up to its newest version, on a dedicated connection.
 *
 * Runs in one transaction under a transaction-scoped advisory lock, so two processes opening the
 * same schema at once apply each migration exactly once and the second sees the first's result.
 * Refuses, before changing anything, a schema at a newer version ({@link PostgresSchemaTooNewError})
 * or one whose recorded migration names differ from ours ({@link PostgresSchemaDriftError}).
 */
export async function applyMigrations(
  client: PostgresQueryable,
  schemaName: string,
  quotedSchema: string,
  track: MigrationTrack = SESSION_TRACK,
): Promise<MigrationOutcome> {
  const { migrations, family } = track;
  const supported = trackVersion(track);
  const ledger = `${quotedSchema}.${track.ledgerTable}`;
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      advisoryLockKey(schemaName, track === SESSION_TRACK ? "migrate" : `migrate:${family}`),
    ]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${quotedSchema}`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${ledger} (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    );
    const { rows } = await client.query(`SELECT version, name FROM ${ledger} ORDER BY version`);
    const recorded = rows as RecordedMigration[];
    const previous = recorded.reduce((max, r) => Math.max(max, r.version), 0);
    if (previous > supported) {
      throw new PostgresSchemaTooNewError(schemaName, previous, supported, family);
    }
    const pending = pendingMigrations(schemaName, recorded, migrations, family);
    for (const migration of pending) {
      for (const sql of migration.statements(quotedSchema)) await client.query(sql);
      await client.query(`INSERT INTO ${ledger} (version, name) VALUES ($1, $2)`, [
        migration.version,
        migration.name,
      ]);
    }
    await client.query("COMMIT");
    return {
      previousVersion: previous,
      currentVersion: supported,
      applied: pending.map((m) => m.version),
    };
  } catch (err) {
    await rollbackOrAttach(client, err);
    throw err;
  }
}

interface RecordedMigration {
  readonly version: number;
  readonly name: string;
}

/**
 * The migrations not yet recorded, in version order. Throws {@link PostgresSchemaDriftError} when
 * a recorded version is unknown to this release or carries a different name.
 */
function pendingMigrations(
  schemaName: string,
  recorded: readonly RecordedMigration[],
  migrations: readonly SchemaMigration[],
  family: string,
): SchemaMigration[] {
  const done = new Set<number>();
  for (const row of recorded) {
    const ours = migrations.find((m) => m.version === row.version);
    if (ours === undefined || ours.name !== row.name) {
      throw new PostgresSchemaDriftError(
        schemaName,
        row.version,
        row.name,
        ours?.name ?? "(none)",
        family,
      );
    }
    done.add(row.version);
  }
  return migrations.filter((m) => !done.has(m.version)).sort((a, b) => a.version - b.version);
}

/**
 * Roll back after `failure`. When the rollback itself fails, the connection is in an unknown state:
 * the rollback error is thrown wrapped with the original, so neither is lost.
 */
export async function rollbackOrAttach(client: PostgresQueryable, failure: unknown): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch (rollbackError) {
    throw new AggregateError(
      [failure, rollbackError],
      "PostgreSQL ROLLBACK failed after an earlier error",
    );
  }
}
