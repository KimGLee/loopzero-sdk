import {
  type ForkRecordsOptions,
  type ForkRecordsResult,
  SessionForkError,
  type SessionRecord,
  type SessionStore,
  selectForkedRecords,
} from "loopzero-sdk";
import { SessionBusyError } from "loopzero-sdk/persistence";

import { advisoryLockKey } from "./internal/lock-key.js";
import { SESSION_TRACK } from "./internal/migrations.js";
import type { PostgresPoolClient } from "./internal/pool.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";

/**
 * Options for {@link PostgresSessionStore}. Give exactly one of `connectionString` and `pool`; the
 * fields are those of {@link PostgresConnectionOptions}.
 *
 * @public
 */
export type PostgresSessionStoreOptions = PostgresConnectionOptions;

/** A stored row back to the record that was appended: the text is the record's own JSON. */
function recordFromRow(row: { record: string }): SessionRecord {
  return JSON.parse(row.record) as SessionRecord;
}

/** A held lease: the connection that owns the advisory lock, and whether it was lost. */
interface Lease {
  readonly client: PostgresPoolClient;
  lost: Error | undefined;
  readonly onError: (err: Error) => void;
}

/**
 * A {@link SessionStore} that keeps the native session records in PostgreSQL. Pass it as
 * `local.sessionStore`.
 *
 * Same contract as `SqliteSessionStore`: records come back exactly as appended (stored as text, not
 * JSONB, so key order and every value survive), in append order, isolated per agent; an append is
 * one transaction, so a batch lands whole or not at all; a read that cannot reach the database
 * rejects with {@link PostgresStorageError} instead of returning `[]`.
 *
 * Schema: the first call applies the versioned migrations under an advisory lock. A schema written
 * by a newer release rejects every call with {@link PostgresSchemaTooNewError}.
 *
 * Concurrency: appends to one agent are serialised by a transaction-scoped advisory lock, so two
 * hosts appending to the same agent never interleave inside a batch. On top of that the store
 * offers the optional single-writer lease (`acquire` / `release`): a session advisory lock held on
 * a dedicated connection. A second store asking for a held agent gets `SessionBusyError`, and the
 * lease ends by itself if the holder's connection drops, so a crashed process never leaves a
 * session locked.
 *
 * @public
 */
export class PostgresSessionStore extends PostgresStoreBase implements SessionStore {
  private readonly leases = new Map<string, Promise<Lease>>();

  constructor(options: PostgresSessionStoreOptions) {
    super("PostgresSessionStore", options, [SESSION_TRACK]);
  }

  async readRecords(agentId: string): Promise<SessionRecord[]> {
    const rows = await this.query<{ record: string }>(
      "readRecords",
      `SELECT record FROM ${this.quotedSchema}.session_records WHERE agent_id = $1 ORDER BY seq`,
      [agentId],
      agentId,
    );
    return rows.map(recordFromRow);
  }

  async appendRecords(agentId: string, records: readonly SessionRecord[]): Promise<void> {
    if (records.length === 0) return;
    const serialized = records.map((r) => JSON.stringify(r));
    await this.transaction(
      "appendRecords",
      async (client) => {
        await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
          advisoryLockKey(this.schemaName, "append", agentId),
        ]);
        await client.query(
          `INSERT INTO ${this.quotedSchema}.session_records (agent_id, record) ` +
            "SELECT $1, t.record FROM unnest($2::text[]) WITH ORDINALITY AS t(record, ord) ORDER BY t.ord",
          [agentId, serialized],
        );
      },
      agentId,
    );
  }

  async readOwner(agentId: string): Promise<string | undefined> {
    const rows = await this.query<{ owner_id: string }>(
      "readOwner",
      `SELECT owner_id FROM ${this.quotedSchema}.session_owners WHERE agent_id = $1`,
      [agentId],
      agentId,
    );
    return rows[0]?.owner_id;
  }

  async writeOwner(agentId: string, ownerId: string): Promise<void> {
    await this.query(
      "writeOwner",
      `INSERT INTO ${this.quotedSchema}.session_owners (agent_id, owner_id) VALUES ($1, $2) ` +
        "ON CONFLICT (agent_id) DO UPDATE SET owner_id = EXCLUDED.owner_id",
      [agentId, ownerId],
      agentId,
    );
  }

  /**
   * Copy `sourceAgentId`'s records, or the part `options` selects, into `targetAgentId`, which must
   * have none. One transaction holds the target's append lock, so no append to the target lands
   * between the emptiness check and the copy; the source is only read.
   */
  async forkRecords(
    sourceAgentId: string,
    targetAgentId: string,
    options?: ForkRecordsOptions,
  ): Promise<ForkRecordsResult> {
    if (sourceAgentId === targetAgentId) {
      throw new SessionForkError(
        `forkRecords: source and target are both "${sourceAgentId}"; a fork writes a new session`,
        "session_fork_same_session",
      );
    }
    return this.transaction(
      "forkRecords",
      async (client) => {
        await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
          advisoryLockKey(this.schemaName, "append", targetAgentId),
        ]);
        const existing = await client.query(
          `SELECT count(*) AS count FROM ${this.quotedSchema}.session_records WHERE agent_id = $1`,
          [targetAgentId],
        );
        const count = Number((existing.rows[0] as { count: string } | undefined)?.count ?? 0);
        if (count > 0) {
          throw new SessionForkError(
            `forkRecords: target session "${targetAgentId}" already has ${count} record(s); fork into a new id`,
            "session_fork_target_exists",
          );
        }
        const source = await client.query(
          `SELECT record FROM ${this.quotedSchema}.session_records WHERE agent_id = $1 ORDER BY seq`,
          [sourceAgentId],
        );
        const selected = selectForkedRecords(
          (source.rows as { record: string }[]).map(recordFromRow),
          options,
        );
        if (selected.length > 0) {
          await client.query(
            `INSERT INTO ${this.quotedSchema}.session_records (agent_id, record) ` +
              "SELECT $1, t.record FROM unnest($2::text[]) WITH ORDINALITY AS t(record, ord) ORDER BY t.ord",
            [targetAgentId, selected.map((r) => JSON.stringify(r))],
          );
        }
        return { copied: selected.length };
      },
      targetAgentId,
    );
  }

  /**
   * Take the single-writer lease on `agentId`. Rejects with `SessionBusyError` when another store
   * (in this process or any other) holds it. Holding it already in this store is a no-op, unless
   * the connection that held it was lost, in which case the lease is taken again.
   */
  async acquire(agentId: string): Promise<void> {
    const held = this.leases.get(agentId);
    if (held !== undefined) {
      const lease = await held;
      if (lease.lost === undefined) return;
      this.leases.delete(agentId);
      lease.client.off?.("error", lease.onError);
      lease.client.release(true);
    }
    const taking = this.takeLease(agentId);
    this.leases.set(agentId, taking);
    try {
      await taking;
    } catch (err) {
      this.leases.delete(agentId);
      throw err;
    }
  }

  private async takeLease(agentId: string): Promise<Lease> {
    await this.ready();
    let client: PostgresPoolClient;
    try {
      client = await this.pool().connect();
    } catch (err) {
      this.fail("acquire", err, agentId);
    }
    let taken: boolean;
    try {
      const { rows } = await client.query("SELECT pg_try_advisory_lock($1::bigint) AS taken", [
        advisoryLockKey(this.schemaName, "lease", agentId),
      ]);
      taken = (rows[0] as { taken: boolean } | undefined)?.taken === true;
    } catch (err) {
      client.release(err instanceof Error ? err : true);
      this.fail("acquire", err, agentId);
    }
    if (!taken) {
      client.release();
      throw new SessionBusyError(`postgres:${this.schemaName}/${agentId}`);
    }
    // A checked-out connection has no error listener of the pool's, so a server-side drop would be
    // an unhandled `error` event that ends the process. Losing the connection also loses the lock;
    // the loss is recorded, reported by `release`, and makes the next `acquire` take it again.
    const lease: Lease = {
      client,
      lost: undefined,
      onError: (err: Error) => {
        if (lease.lost !== undefined) return; // the same loss, reported again as the socket closes
        lease.lost = err;
        process.emitWarning(
          `the PostgreSQL connection holding the lease on agent "${agentId}" (schema ` +
            `"${this.schemaName}") was lost, and the lease with it: ${err.message}`,
          "PostgresLeaseLost",
        );
      },
    };
    client.on?.("error", lease.onError);
    return lease;
  }

  /**
   * Give up the lease on `agentId`. A no-op when this store does not hold it. Rejects with
   * {@link PostgresStorageError} when the connection holding the lease was lost before this call:
   * the session was unprotected from that moment on, which the caller may need to know.
   */
  async release(agentId: string): Promise<void> {
    const held = this.leases.get(agentId);
    if (held === undefined) return;
    this.leases.delete(agentId);
    const { client, lost, onError } = await held;
    client.off?.("error", onError);
    if (lost !== undefined) {
      client.release(lost);
      this.fail("release", lost, agentId);
    }
    try {
      await client.query("SELECT pg_advisory_unlock($1::bigint)", [
        advisoryLockKey(this.schemaName, "lease", agentId),
      ]);
    } catch (err) {
      // Destroying the connection ends the session, and the server drops the lock with it.
      client.release(err instanceof Error ? err : true);
      this.fail("release", err, agentId);
    }
    client.release();
  }

  /**
   * Release every lease this store holds and, when the store opened its own pool, end it. The
   * store stays usable: the next call opens a new pool. A pool passed in `pool` is left open.
   */
  override async dispose(): Promise<void> {
    const failures: unknown[] = [];
    for (const agentId of [...this.leases.keys()]) {
      await this.release(agentId).catch((err: unknown) => failures.push(err));
    }
    await this.endOwnedPool(failures);
    this.reportDisposeFailures(failures);
  }
}
