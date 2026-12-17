/**
 * A ledger for spend that is paid before the call: a provider billed per request (speech, video,
 * image) whose cost is known up front. The cost is reserved under a cap for a calendar period in
 * UTC before the provider is asked, and given back when the provider never served the call.
 *
 * This is not the run budget of {@link createBudget} or {@link createUsdBudgetTracker}: those count
 * tokens after a model answered, in memory, for one process. A `SpendLedger` refuses before the
 * money is spent, and its PostgreSQL implementation (`PostgresSpendLedger` in
 * `loopzero-storage-postgres`) holds one cap for every process of an instance.
 */
import { randomUUID } from "node:crypto";

import { LoopZeroAgentError } from "loopzero-sdk/errors";

/**
 * A calendar period in UTC. Its start is inclusive and its end exclusive.
 *
 * @public
 */
export type SpendPeriod = "utc-day" | "utc-month";

/**
 * One cost to reserve.
 *
 * @public
 */
export interface SpendEntry {
  /** What the cap is on, such as `"elevenlabs"` or `"fal"`. Each key has its own cap. */
  readonly key: string;
  /** The cost in USD, finite and not negative. */
  readonly costUsd: number;
  /** Free labels for reports (project, model, agent). They never change the sum. */
  readonly tags?: Readonly<Record<string, string>>;
  /** When the cost happens, which picks its period. Defaults to the ledger's clock. */
  readonly at?: Date;
}

/**
 * The cap a reservation must fit under.
 *
 * @public
 */
export interface SpendCap {
  /** The most a key may spend in one period, in USD. */
  readonly capUsd: number;
  readonly period: SpendPeriod;
}

/**
 * A cost that was reserved. Pass its `id` to {@link SpendLedger.release} when the call it paid
 * for did not happen.
 *
 * @public
 */
export interface SpendReservation {
  readonly id: string;
  readonly key: string;
  readonly costUsd: number;
}

/**
 * What {@link SpendLedger.reserve} answered. `spentUsd` is the period's spend for the key: with
 * this reservation when it was made, and without it (nothing was recorded) when it was over the cap.
 *
 * @public
 */
export type ReserveResult =
  | {
      readonly status: "reserved";
      readonly reservation: SpendReservation;
      readonly spentUsd: number;
    }
  | { readonly status: "over_cap"; readonly spentUsd: number; readonly capUsd: number };

/**
 * A ledger of spend paid before the call, with a cap per key and period.
 *
 * `reserve` is atomic: two reservations of the same key never read the same sum, so racing callers
 * can never pass the cap together.
 *
 * @public
 */
export interface SpendLedger {
  /**
   * Record `entry` when the key's spend in the period of `entry.at` plus `entry.costUsd` stays
   * within `cap.capUsd`; otherwise record nothing and answer `over_cap`.
   *
   * @throws RangeError when the key is empty or a cost or the cap is not a finite non-negative number.
   */
  reserve(entry: SpendEntry, cap: SpendCap): Promise<ReserveResult>;
  /** Give back a reservation the provider never served. Releasing it again, or an unknown id, does nothing. */
  release(reservationId: string): Promise<void>;
  /** The key's spend in the period that holds `now` (default: the ledger's clock). */
  spent(key: string, period: SpendPeriod, now?: Date): Promise<number>;
}

/**
 * The start (inclusive) and end (exclusive) of the UTC period that holds `now`.
 *
 * @throws RangeError for a period this release does not know.
 * @public
 */
export function periodBounds(
  period: SpendPeriod,
  now: Date = new Date(),
): { from: Date; to: Date } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  switch (period) {
    case "utc-month":
      return {
        from: new Date(Date.UTC(year, month, 1)),
        to: new Date(Date.UTC(year, month + 1, 1)),
      };
    case "utc-day": {
      const day = now.getUTCDate();
      return {
        from: new Date(Date.UTC(year, month, day)),
        to: new Date(Date.UTC(year, month, day + 1)),
      };
    }
    default:
      throw new RangeError(
        `unknown spend period ${JSON.stringify(period)}: use "utc-day" or "utc-month"`,
      );
  }
}

/**
 * Check a reservation's inputs before anything is read or written, as every {@link SpendLedger}
 * must: a non-empty key, a finite non-negative cost and cap, and a known period. Exported so other
 * implementations of the port refuse the same inputs with the same errors.
 *
 * @throws RangeError naming the input that is wrong.
 * @public
 */
export function assertSpendInputs(entry: SpendEntry, cap: SpendCap): void {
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
  periodBounds(cap.period);
}

/**
 * Sums of binary floats drift (0.1 + 0.2 > 0.3), so a cost that lands within this much of the cap
 * still fits. A nanodollar is far below any price a provider bills.
 */
const FLOAT_TOLERANCE_USD = 1e-9;

/**
 * Options for {@link createMemorySpendLedger}.
 *
 * @public
 */
export interface MemorySpendLedgerOptions {
  /** The clock for entries without `at` and for `spent` without `now`. Default: the system clock. */
  readonly now?: () => Date;
}

interface MemoryRow {
  readonly key: string;
  readonly costUsd: number;
  readonly at: number;
}

/**
 * A {@link SpendLedger} in this process's memory, lost when it exits.
 *
 * For tests and for an app that runs as a single process. Two processes each hold their own
 * ledger, so together they can spend up to twice the cap: use `PostgresSpendLedger` from
 * `loopzero-storage-postgres` when more than one process shares a cap.
 *
 * @public
 */
export function createMemorySpendLedger(options: MemorySpendLedgerOptions = {}): SpendLedger {
  const clock = options.now ?? (() => new Date());
  const rows = new Map<string, MemoryRow>();

  const sum = (key: string, period: SpendPeriod, now: Date): number => {
    const { from, to } = periodBounds(period, now);
    let total = 0;
    for (const row of rows.values()) {
      if (row.key === key && row.at >= from.getTime() && row.at < to.getTime())
        total += row.costUsd;
    }
    return total;
  };

  return {
    // Nothing between the sum and the insert yields to the event loop, which is what makes this
    // atomic inside one process.
    async reserve(entry, cap) {
      assertSpendInputs(entry, cap);
      const at = entry.at ?? clock();
      const spentUsd = sum(entry.key, cap.period, at);
      if (spentUsd + entry.costUsd > cap.capUsd + FLOAT_TOLERANCE_USD) {
        return { status: "over_cap", spentUsd, capUsd: cap.capUsd };
      }
      const id = randomUUID();
      rows.set(id, { key: entry.key, costUsd: entry.costUsd, at: at.getTime() });
      return {
        status: "reserved",
        reservation: { id, key: entry.key, costUsd: entry.costUsd },
        spentUsd: spentUsd + entry.costUsd,
      };
    },
    async release(reservationId) {
      rows.delete(reservationId);
    },
    async spent(key, period, now) {
      return sum(key, period, now ?? clock());
    },
  };
}

/**
 * A reservation did not fit under its cap. Nothing was recorded, so there is nothing to release.
 * Retry in the next period, or raise the cap.
 *
 * @public
 */
export class SpendCapExceededError extends LoopZeroAgentError {
  override readonly name = "SpendCapExceededError";

  constructor(
    readonly key: string,
    readonly costUsd: number,
    readonly spentUsd: number,
    readonly capUsd: number,
    readonly period: SpendPeriod,
  ) {
    super(
      `spend cap for "${key}" exceeded: ${costUsd} USD more on top of ${spentUsd} USD spent this ` +
        `${period} passes the cap of ${capUsd} USD`,
      { code: "spend_cap_exceeded", isRetryable: false },
    );
  }
}

/**
 * {@link SpendLedger.reserve}, throwing {@link SpendCapExceededError} instead of answering `over_cap`.
 *
 * @public
 */
export async function reserveOrThrow(
  ledger: SpendLedger,
  entry: SpendEntry,
  cap: SpendCap,
): Promise<SpendReservation> {
  const result = await ledger.reserve(entry, cap);
  if (result.status === "reserved") return result.reservation;
  throw new SpendCapExceededError(
    entry.key,
    entry.costUsd,
    result.spentUsd,
    result.capUsd,
    cap.period,
  );
}

/**
 * Options for {@link spendGate}: the key every reservation goes under, its cap, and its tags.
 *
 * @public
 */
export interface SpendGateOptions extends SpendCap {
  readonly key: string;
  readonly tags?: Readonly<Record<string, string>>;
}

/**
 * A reservation gate over one key of a ledger.
 *
 * @public
 */
export interface SpendLedgerGate {
  /** Reserve the cost; `null` when it does not fit under the cap. */
  reserve(costUsd: number): Promise<string | null>;
  /** Give back a reservation nothing was spent on. */
  release(reservation: string): Promise<void>;
}

/**
 * One key of `ledger` as a gate with the shape of `SpendGate` from `loopzero-sdk-tools/voice`, so
 * `createCachedSpeech({ spend: spendGate(ledger, { key, capUsd, period }) })` pays under the cap
 * without either package depending on the other.
 *
 * @public
 */
export function spendGate(ledger: SpendLedger, options: SpendGateOptions): SpendLedgerGate {
  const { key, capUsd, period, tags } = options;
  const cap: SpendCap = { capUsd, period };
  return {
    async reserve(costUsd) {
      const entry: SpendEntry = tags === undefined ? { key, costUsd } : { key, costUsd, tags };
      const result = await ledger.reserve(entry, cap);
      return result.status === "reserved" ? result.reservation.id : null;
    },
    release: (reservation) => ledger.release(reservation),
  };
}
