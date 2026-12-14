import { DELIVERY_TRACK } from "./internal/family-tracks.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";

/**
 * Options for {@link PostgresDeliveryLedger}. Give exactly one of `connectionString` and `pool`.
 *
 * @public
 */
export type PostgresDeliveryLedgerOptions = PostgresConnectionOptions;

/**
 * Which inbound deliveries were already handled, in PostgreSQL, so a sender's retry runs once
 * across restarts and across every process that shares the schema. It has the shape of
 * `DeliveryLedger` from `loopzero-gateway`: pass it as `deliveries` to `createTrigger` or as
 * `wakes` to `RaftAdapter`.
 *
 * A claim is one statement, so two processes claiming the same key at once cannot both win, and
 * the window is measured with the database clock, so hosts with skewed clocks agree. A call that
 * cannot reach the database rejects with `PostgresStorageError`.
 *
 * @public
 */
export class PostgresDeliveryLedger extends PostgresStoreBase {
  constructor(options: PostgresDeliveryLedgerOptions) {
    super("PostgresDeliveryLedger", options, [DELIVERY_TRACK]);
  }

  /**
   * Claims `key` for `ttlMs`: `true` the first time inside that window, `false` while an earlier
   * claim is live. An expired claim is taken over.
   *
   * @throws RangeError when `ttlMs` is not a positive number.
   */
  async claim(key: string, ttlMs: number): Promise<boolean> {
    if (!(ttlMs > 0) || !Number.isFinite(ttlMs)) {
      throw new RangeError(`PostgresDeliveryLedger.claim: ttlMs must be positive, got ${ttlMs}`);
    }
    const rows = await this.query<{ delivery_key: string }>(
      "claimDelivery",
      `INSERT INTO ${this.quotedSchema}.delivery_claims AS c (delivery_key, expires_at) ` +
        "VALUES ($1, now() + make_interval(secs => $2::double precision / 1000)) " +
        "ON CONFLICT (delivery_key) DO UPDATE SET expires_at = EXCLUDED.expires_at " +
        "WHERE c.expires_at <= now() RETURNING delivery_key",
      [key, ttlMs],
    );
    return rows.length === 1;
  }

  /** Forgets `key`, so the next delivery with it is handled. */
  async release(key: string): Promise<void> {
    await this.query(
      "releaseDelivery",
      `DELETE FROM ${this.quotedSchema}.delivery_claims WHERE delivery_key = $1`,
      [key],
    );
  }
}
