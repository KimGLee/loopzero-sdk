import { randomUUID } from "node:crypto";

import type {
  ReserveResult,
  SpendCap,
  SpendEntry,
  SpendLedger,
  SpendPeriod,
} from "loopzero-sdk-budget";

import { advisoryLockKey } from "./internal/lock-key.js";
import type { MigrationTrack } from "./internal/migrations.js";
import { quoteTableName } from "./internal/schema-name.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";

/**
 * Options for {@link PostgresSpendLedger}. Give exactly one of `connectionString` and `pool`.
 *
 * @public
 */
export interface PostgresSpendLedgerOptions extends PostgresConnectionOptions {
  /**
   * The table that holds the reservations, created inside `schemaName` on first use. 1 to 48
   * lowercase letters, digits or underscores. Default `"loopzero_spend"`.
   */
  readonly table?: string;
}

const DEFAULT_TABLE = "loopzero_spend";

/** The unit `date_trunc` and `interval` take for each period. */
const PERIOD_UNIT: Readonly<Record<SpendPeriod, string>> = {
  "utc-day": "day",
  "utc-month": "month",
};

/**
 * The migrations of one spend table. The table name is the caller's, so the track is built per name
 * and versioned in its own ledger (`<table>_migrations`); two tables in one schema never share one.
 */
function spendTrack(table: string): MigrationTrack {
  const quoted = quoteTableName(table);
  return {
    family: `spend:${table}`,
    ledgerTable: `${table}_migrations`,
    migrations: [
      {
        version: 1,
        name: "spend_reservations",
        // NUMERIC rather than DOUBLE PRECISION: the sum compared with the cap is exact, so three
        // reservations of 0.1 fit a cap of 0.3.
        statements: (s) => [
          `CREATE TABLE ${s}.${quoted} (reservation_id TEXT PRIMARY KEY, spend_key TEXT NOT NULL, cost_usd NUMERIC NOT NULL CHECK (cost_usd >= 0), tags JSONB NOT NULL DEFAULT '{}', at TIMESTAMPTZ NOT NULL)`,
          `CREATE INDEX "${table}_key_at" ON ${s}.${quoted} (spend_key, at)`,
        ],
      },
    ],
  };
}

/**
 * The UTC period that holds `at`, as a filter on the `at` column: `date_trunc` in UTC, so the server's time zone
 * never moves a month's edge.
 */
function periodFilter(at: string, unit: string): string {
  const start = `date_trunc(${unit}, ${at} AT TIME ZONE 'UTC')`;
  return `at >= (${start}) AT TIME ZONE 'UTC' AND at < (${start} + ('1 ' || ${unit})::interval) AT TIME ZONE 'UTC'`;
}

function unitOf(period: SpendPeriod): string {
  const unit = PERIOD_UNIT[period];
  if (unit === undefined) {
    throw new RangeError(
      `unknown spend period ${JSON.stringify(period)}: use "utc-day" or "utc-month"`,
    );
  }
  return unit;
}

function assertInputs(entry: SpendEntry, cap: SpendCap): void {
  if (typeof entry.key !== "string" || entry.key === "") {
    throw new RangeError("spend key must be a non-empty string");
  }
  if (!Number.isFinite(entry.costUsd) || entry.costUsd < 0) {
    throw new RangeError(
      `spend costUsd must be a finite non-negative number, got ${entry.costUsd}`,
    );
  }
  if (!Number.isFinite(cap.capUsd) || cap.capUsd < 0) {
    throw new RangeError(`spend capUsd must be a finite non-negative number, got ${cap.capUsd}`);
  }
  unitOf(cap.period);
}

/**
 * The `SpendLedger` of `loopzero-sdk-budget` in PostgreSQL: one cap per key and UTC period for
 * every process that shares the table.
 *
 * A reservation runs in one transaction that takes a transaction-scoped advisory lock on its key,
 * sums the key's period, and inserts the row only when it fits, so racing reservations take turns
 * and never pass the cap together. An entry without `at`, and `spent` without `now`, use the
 * database clock, so hosts with skewed clocks agree on the month. A call that cannot reach the
 * database rejects with `PostgresStorageError`.
 *
 * @public
 */
export class PostgresSpendLedger extends PostgresStoreBase implements SpendLedger {
  private readonly table: string;
  private readonly quotedTable: string;

  constructor(options: PostgresSpendLedgerOptions) {
    const table = options.table ?? DEFAULT_TABLE;
    super("PostgresSpendLedger", options, [spendTrack(table)]);
    this.table = table;
    this.quotedTable = `${this.quotedSchema}.${quoteTableName(table)}`;
  }

  /** {@inheritDoc SpendLedger.reserve} */
  async reserve(entry: SpendEntry, cap: SpendCap): Promise<ReserveResult> {
    assertInputs(entry, cap);
    const unit = unitOf(cap.period);
    const at = entry.at?.toISOString() ?? null;
    return this.transaction("reserveSpend", async (client) => {
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        advisoryLockKey(this.schemaName, "spend", `${this.table}\0${entry.key}`),
      ]);
      const { rows } = await client.query(
        `SELECT spent::text AS spent, (spent + $3::numeric <= $4::numeric) AS fits FROM (SELECT coalesce(sum(cost_usd), 0) AS spent FROM ${this.quotedTable} WHERE spend_key = $1 AND ${periodFilter("coalesce($2::timestamptz, now())", "$5::text")}) AS period`,
        [entry.key, at, entry.costUsd, cap.capUsd, unit],
      );
      const { spent, fits } = rows[0] as { spent: string; fits: boolean };
      const spentUsd = Number(spent);
      if (!fits) return { status: "over_cap", spentUsd, capUsd: cap.capUsd };
      const id = randomUUID();
      await client.query(
        `INSERT INTO ${this.quotedTable} (reservation_id, spend_key, cost_usd, tags, at) VALUES ($1, $2, $3::numeric, $4::jsonb, coalesce($5::timestamptz, now()))`,
        [id, entry.key, entry.costUsd, JSON.stringify(entry.tags ?? {}), at],
      );
      return {
        status: "reserved",
        reservation: { id, key: entry.key, costUsd: entry.costUsd },
        spentUsd: spentUsd + entry.costUsd,
      };
    });
  }

  /** {@inheritDoc SpendLedger.release} */
  async release(reservationId: string): Promise<void> {
    await this.query("releaseSpend", `DELETE FROM ${this.quotedTable} WHERE reservation_id = $1`, [
      reservationId,
    ]);
  }

  /** {@inheritDoc SpendLedger.spent} */
  async spent(key: string, period: SpendPeriod, now?: Date): Promise<number> {
    const rows = await this.query<{ spent: string }>(
      "readSpend",
      `SELECT coalesce(sum(cost_usd), 0)::text AS spent FROM ${this.quotedTable} WHERE spend_key = $1 AND ${periodFilter("coalesce($2::timestamptz, now())", "$3::text")}`,
      [key, now?.toISOString() ?? null, unitOf(period)],
    );
    return Number(rows[0]?.spent ?? 0);
  }
}
