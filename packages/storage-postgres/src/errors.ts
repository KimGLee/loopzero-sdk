import { LoopZeroAgentError } from "loopzero-sdk/errors";

/**
 * The database holds a schema written by a newer release of this package.
 *
 * Opening refuses rather than reading or writing: a newer schema may store records in a shape this
 * release does not know, and writing next to them would mix two formats in one table. The fix is
 * to run a release that supports `foundVersion`, or to restore a backup taken before the upgrade.
 * Never edit the `schema_migrations` table to get past this.
 *
 * @public
 */
export class PostgresSchemaTooNewError extends LoopZeroAgentError {
  override readonly name = "PostgresSchemaTooNewError";

  constructor(
    readonly schemaName: string,
    readonly foundVersion: number,
    readonly supportedVersion: number,
    /** The storage family whose ledger holds the newer version (`sessions`, `memory`, ...). */
    readonly family = "sessions",
  ) {
    super(
      `PostgreSQL schema "${schemaName}" (${family}) is at version ${foundVersion}, but this release of ` +
        `loopzero-storage-postgres supports up to version ${supportedVersion}. Run a release ` +
        "that supports it, or restore a backup taken before the upgrade.",
      { code: "postgres_schema_too_new", isRetryable: false },
    );
  }
}

/**
 * A migration recorded in the database does not match the one this release ships under the same
 * version number, so the schema was changed by something other than this package.
 *
 * @public
 */
export class PostgresSchemaDriftError extends LoopZeroAgentError {
  override readonly name = "PostgresSchemaDriftError";

  constructor(
    readonly schemaName: string,
    readonly version: number,
    readonly recordedName: string,
    readonly expectedName: string,
    /** The storage family whose ledger drifted. */
    readonly family = "sessions",
  ) {
    super(
      `PostgreSQL schema "${schemaName}" (${family}) records migration ${version} as "${recordedName}", ` +
        `but this release ships "${expectedName}" under that version. The schema was changed ` +
        "outside loopzero-storage-postgres; restore it from a backup.",
      { code: "postgres_schema_drift", isRetryable: false },
    );
  }
}

/** The store operation that failed, carried on {@link PostgresStorageError}. */
export type PostgresStorageOperation =
  | "migrate"
  | "readRecords"
  | "appendRecords"
  | "forkRecords"
  | "readOwner"
  | "writeOwner"
  | "acquire"
  | "release"
  | "dispose"
  | "writeMemory"
  | "recallMemory"
  | "readMemory"
  | "deleteMemory"
  | "appendUsage"
  | "readUsage"
  | "writeTask"
  | "readTask"
  | "listenTask"
  | "backup"
  | "restore"
  | "importSessions"
  | "openIndex"
  | "readIndex"
  | "writeIndex"
  | "searchIndex"
  | "claimDelivery"
  | "releaseDelivery"
  | "writeWorkflow"
  | "readWorkflow"
  | "writeVectors"
  | "searchVectors"
  | "writeEval"
  | "readEval"
  | "reserveSpend"
  | "releaseSpend"
  | "readSpend";

/**
 * A query against PostgreSQL failed: the server is unreachable, the credentials were refused, or
 * a statement errored. The driver's error is the `cause`.
 *
 * `isRetryable` is true when the failure is a connection-level one (SQLSTATE class 08, or a socket
 * error such as `ECONNREFUSED`), where the same call can succeed once the server is back.
 *
 * @public
 */
export class PostgresStorageError extends LoopZeroAgentError {
  override readonly name = "PostgresStorageError";

  constructor(
    readonly operation: PostgresStorageOperation,
    readonly schemaName: string,
    cause: unknown,
    /** The agent the failed call concerned, for the session and usage families. */
    readonly agentId?: string,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const target = agentId === undefined ? "" : ` for agent "${agentId}"`;
    super(`PostgreSQL ${operation} failed on schema "${schemaName}"${target}: ${detail}`, {
      code: "postgres_storage_failed",
      isRetryable: isConnectionFailure(cause),
      cause,
    });
  }
}

const SOCKET_ERRORS = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EPIPE"]);

/** True for a failure where the same call can succeed once the server is reachable again. */
export function isConnectionFailure(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) return false;
  const code = (cause as { code?: unknown }).code;
  if (typeof code !== "string") return false;
  return code.startsWith("08") || SOCKET_ERRORS.has(code);
}

/**
 * A family needs a PostgreSQL extension the database does not have, and this role could not create
 * it. Vector search needs `vector` (pgvector 0.7 or newer). Install it once as a role with the
 * privilege (`CREATE EXTENSION vector;`), or open the memory store without an embedder to keep
 * keyword search only.
 *
 * @public
 */
export class PostgresExtensionUnavailableError extends LoopZeroAgentError {
  override readonly name = "PostgresExtensionUnavailableError";

  constructor(
    readonly extension: string,
    readonly schemaName: string,
    cause: unknown,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `PostgreSQL extension "${extension}" is not installed in the database of schema ` +
        `"${schemaName}" and could not be created: ${detail}. Run CREATE EXTENSION ${extension}; ` +
        "as a role allowed to, then retry.",
      { code: "postgres_extension_unavailable", isRetryable: false, cause },
    );
  }
}

/**
 * A restore or an import was pointed at data that is already there: a restore needs every table of
 * the target schema empty, and a session import refuses an agent that already has records. Nothing
 * was written. Restore into a fresh schema, or drop the conflicting data first.
 *
 * @public
 */
export class PostgresTargetNotEmptyError extends LoopZeroAgentError {
  override readonly name = "PostgresTargetNotEmptyError";

  constructor(
    readonly schemaName: string,
    /** What already holds data: a table name, or `session_records of agent "<id>"`. */
    readonly occupied: string,
  ) {
    super(
      `PostgreSQL schema "${schemaName}" already holds data in ${occupied}; nothing was written. ` +
        "Restore or import into an empty schema.",
      { code: "postgres_target_not_empty", isRetryable: false },
    );
  }
}

/**
 * A backup file is not one this package wrote, is truncated, or names a table this release does not
 * know. Nothing was written.
 *
 * @public
 */
export class PostgresBackupFormatError extends LoopZeroAgentError {
  override readonly name = "PostgresBackupFormatError";

  constructor(
    readonly filePath: string,
    readonly lineNumber: number,
    readonly reason: string,
  ) {
    super(`PostgreSQL backup "${filePath}" line ${lineNumber}: ${reason}`, {
      code: "postgres_backup_invalid",
      isRetryable: false,
    });
  }
}
