import { SessionForkError } from "loopzero-sdk";
import { ConfigurationError } from "loopzero-sdk/errors";
import pg from "pg";

import {
  PostgresBackupFormatError,
  PostgresExtensionUnavailableError,
  PostgresSchemaDriftError,
  PostgresSchemaTooNewError,
  PostgresStorageError,
  type PostgresStorageOperation,
  PostgresTargetNotEmptyError,
} from "../errors.js";
import { applyMigrations, type MigrationTrack, rollbackOrAttach } from "./migrations.js";
import type { PostgresPool, PostgresPoolClient } from "./pool.js";
import { DEFAULT_SCHEMA_NAME, quoteSchemaName } from "./schema-name.js";

/**
 * Where a store connects and which schema it works in. Give exactly one of `connectionString` and
 * `pool`.
 *
 * @public
 */
export interface PostgresConnectionOptions {
  /**
   * A `postgres://` or `postgresql://` URL. The store opens its own pool from it, ends that pool on
   * `dispose`, and opens a new one if it is used again afterwards.
   */
  readonly connectionString?: string;
  /**
   * A pool the caller owns, for example one `pg.Pool` shared with other stores. The store never
   * ends it. It must give out session-level connections (see {@link PostgresPool}).
   */
  readonly pool?: PostgresPool;
  /**
   * The PostgreSQL schema that holds the tables. Created when missing. Default `"loopzero"`.
   * Two stores on different schemas of one database are fully independent.
   */
  readonly schemaName?: string;
}

/** Errors that already carry their own meaning and pass through {@link PostgresStoreBase.fail}. */
function isOwnError(err: unknown): boolean {
  return (
    err instanceof PostgresSchemaTooNewError ||
    err instanceof PostgresSchemaDriftError ||
    err instanceof PostgresStorageError ||
    err instanceof PostgresExtensionUnavailableError ||
    err instanceof PostgresBackupFormatError ||
    err instanceof PostgresTargetNotEmptyError ||
    // A refusal the SessionStore contract defines, not a database failure: it reaches the caller
    // with its own code.
    err instanceof SessionForkError
  );
}

/**
 * What every store of this package shares: validating the connection options, owning or borrowing
 * the pool, applying its families' migrations once per pool, and turning a driver failure into a
 * {@link PostgresStorageError} that names the operation.
 */
export abstract class PostgresStoreBase {
  /** The PostgreSQL schema this store works in. */
  readonly schemaName: string;
  protected readonly quotedSchema: string;
  private readonly connectionString: string | undefined;
  private readonly injectedPool: PostgresPool | undefined;
  private ownedPool: PostgresPool | undefined;
  private readyPromise: Promise<void> | undefined;

  protected constructor(
    storeName: string,
    options: PostgresConnectionOptions,
    private readonly tracks: readonly MigrationTrack[],
  ) {
    const hasUrl = options.connectionString !== undefined;
    const hasPool = options.pool !== undefined;
    if (hasUrl === hasPool) {
      throw new ConfigurationError(
        `${storeName} needs exactly one of connectionString and pool ` +
          `(got ${hasUrl ? "both" : "neither"})`,
      );
    }
    if (hasUrl && !/^postgres(ql)?:\/\//i.test(options.connectionString ?? "")) {
      throw new ConfigurationError(
        `${storeName} connectionString must start with postgres:// or postgresql://`,
      );
    }
    this.schemaName = options.schemaName ?? DEFAULT_SCHEMA_NAME;
    this.quotedSchema = quoteSchemaName(this.schemaName);
    this.connectionString = options.connectionString;
    this.injectedPool = options.pool;
  }

  protected pool(): PostgresPool {
    if (this.injectedPool !== undefined) return this.injectedPool;
    if (this.ownedPool === undefined) {
      const pool = new pg.Pool({ connectionString: this.connectionString });
      // An idle connection the server dropped (restart, failover, admin kill) is emitted here, and
      // an `error` event with no listener crashes the process. The pool already discards that
      // connection and the next query opens a new one, so this reports it and lets work go on.
      pool.on("error", (err: Error) => {
        process.emitWarning(
          `an idle PostgreSQL connection of schema "${this.schemaName}" was closed: ${err.message}`,
          "PostgresIdleConnectionLost",
        );
      });
      this.ownedPool = pool;
    }
    return this.ownedPool;
  }

  protected fail(operation: PostgresStorageOperation, err: unknown, agentId?: string): never {
    if (isOwnError(err)) throw err;
    throw new PostgresStorageError(operation, this.schemaName, err, agentId);
  }

  /**
   * Bring every family this store uses up to date, in order, on `client`. A store whose family
   * needs an extension overrides this to install it first.
   */
  protected async migrate(client: PostgresPoolClient): Promise<void> {
    for (const track of this.tracks) {
      await applyMigrations(client, this.schemaName, this.quotedSchema, track);
    }
  }

  /** Apply the migrations once per pool. A failed attempt is retried on the next call. */
  protected ready(): Promise<void> {
    this.readyPromise ??= (async () => {
      const client = await this.pool()
        .connect()
        .catch((err: unknown) => this.fail("migrate", err));
      try {
        await this.migrate(client);
        client.release();
      } catch (err) {
        client.release(err instanceof Error ? err : true);
        this.fail("migrate", err);
      }
    })();
    this.readyPromise.catch(() => {
      this.readyPromise = undefined;
    });
    return this.readyPromise;
  }

  /** Run one parameterised statement after the migrations, wrapping a failure as `operation`. */
  protected async query<Row>(
    operation: PostgresStorageOperation,
    text: string,
    values: unknown[] = [],
    agentId?: string,
  ): Promise<Row[]> {
    await this.ready();
    try {
      const { rows } = await this.pool().query(text, values);
      return rows as Row[];
    } catch (err) {
      this.fail(operation, err, agentId);
    }
  }

  /** Run `body` on a dedicated connection after the migrations, outside any transaction. */
  protected async withClient<T>(
    operation: PostgresStorageOperation,
    body: (client: PostgresPoolClient) => Promise<T>,
  ): Promise<T> {
    await this.ready();
    let client: PostgresPoolClient;
    try {
      client = await this.pool().connect();
    } catch (err) {
      this.fail(operation, err);
    }
    try {
      const result = await body(client);
      client.release();
      return result;
    } catch (err) {
      client.release(err instanceof Error ? err : true);
      this.fail(operation, err);
    }
  }

  /**
   * Run `body` in one transaction on a dedicated connection: committed when it resolves, rolled back
   * when it throws. A failure reaches the caller as `operation`, typed errors passing through.
   */
  protected async transaction<T>(
    operation: PostgresStorageOperation,
    body: (client: PostgresPoolClient) => Promise<T>,
    agentId?: string,
  ): Promise<T> {
    await this.ready();
    let client: PostgresPoolClient;
    try {
      client = await this.pool().connect();
    } catch (err) {
      this.fail(operation, err, agentId);
    }
    try {
      await client.query("BEGIN");
      let result: T;
      try {
        result = await body(client);
        await client.query("COMMIT");
      } catch (err) {
        await rollbackOrAttach(client, err);
        throw err;
      }
      client.release();
      return result;
    } catch (err) {
      client.release(err instanceof Error ? err : true);
      this.fail(operation, err, agentId);
    }
  }

  /**
   * When the store opened its own pool, end it. The store stays usable: the next call opens a new
   * pool. A pool passed in `pool` is left open.
   */
  protected async endOwnedPool(failures: unknown[]): Promise<void> {
    const owned = this.ownedPool;
    this.ownedPool = undefined;
    if (this.injectedPool === undefined) this.readyPromise = undefined;
    if (owned !== undefined) await owned.end().catch((err: unknown) => failures.push(err));
  }

  /** Report the failures collected while closing, one as itself and several as an aggregate. */
  protected reportDisposeFailures(failures: readonly unknown[]): void {
    if (failures.length === 1) this.fail("dispose", failures[0]);
    if (failures.length > 1) {
      this.fail("dispose", new AggregateError(failures, "several resources failed to close"));
    }
  }

  /** End the store's own pool, if it opened one. */
  async dispose(): Promise<void> {
    const failures: unknown[] = [];
    await this.endOwnedPool(failures);
    this.reportDisposeFailures(failures);
  }
}
