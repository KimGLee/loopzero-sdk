import { ConfigurationError } from "loopzero-sdk/errors";

/** The schema used when the caller names none. */
export const DEFAULT_SCHEMA_NAME = "loopzero";

const VALID = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Validate a PostgreSQL schema name and return it double-quoted for interpolation into DDL.
 *
 * Schema names cannot be bound as query parameters, so this is the one place a caller-supplied
 * string reaches SQL text. The accepted set is deliberately narrow (lowercase letters, digits and
 * underscores, at most 63 bytes, the server's identifier limit) and `pg_` is refused because
 * PostgreSQL reserves that prefix for system schemas.
 */
export function quoteSchemaName(schemaName: string): string {
  if (!VALID.test(schemaName) || schemaName.startsWith("pg_")) {
    throw new ConfigurationError(
      `invalid PostgreSQL schema name ${JSON.stringify(schemaName)}: use 1 to 63 lowercase ` +
        "letters, digits or underscores, starting with a letter or underscore, and not starting with pg_",
    );
  }
  return `"${schemaName}"`;
}

const VALID_TABLE = /^[a-z_][a-z0-9_]{0,47}$/;

/**
 * Validate a caller-chosen table name and return it double-quoted, as {@link quoteSchemaName} does
 * for schemas. At most 48 bytes, so the names derived from it (its migration ledger, its indexes)
 * stay within the server's 63-byte identifier limit.
 */
export function quoteTableName(tableName: string): string {
  if (!VALID_TABLE.test(tableName) || tableName.startsWith("pg_")) {
    throw new ConfigurationError(
      `invalid PostgreSQL table name ${JSON.stringify(tableName)}: use 1 to 48 lowercase ` +
        "letters, digits or underscores, starting with a letter or underscore, and not starting with pg_",
    );
  }
  return `"${tableName}"`;
}
