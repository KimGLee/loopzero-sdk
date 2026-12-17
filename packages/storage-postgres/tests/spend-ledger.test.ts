/**
 * The `SpendLedger` contract of `loopzero-sdk-budget`, run on the in-memory ledger and on
 * `PostgresSpendLedger` so the two answer alike, then what only the PostgreSQL ledger promises:
 * racing processes never pass a cap, reservations outlive the process, and the table name is checked.
 */
import { ConfigurationError } from "loopzero-sdk/errors";
import { createMemorySpendLedger, type SpendLedger } from "loopzero-sdk-budget";
import { afterAll, describe, expect, it } from "vitest";

import { PostgresStorageError } from "../src/index.js";
import { PostgresSpendLedger } from "../src/spend.js";
import {
  adminQuery,
  dropCreatedSchemas,
  freshSchemaName,
  NO_PG,
  PG_URL,
  UNREACHABLE_URL,
} from "./_postgres.js";

const opened: PostgresSpendLedger[] = [];
afterAll(async () => {
  await Promise.all(opened.splice(0).map((l) => l.dispose()));
  await dropCreatedSchemas();
});

function postgresLedger(schemaName: string, table?: string): PostgresSpendLedger {
  const ledger = new PostgresSpendLedger({ connectionString: PG_URL, schemaName, table });
  opened.push(ledger);
  return ledger;
}

const MONTH_CAP_10 = { capUsd: 10, period: "utc-month" } as const;
const DEC_31_LAST_SECOND = new Date("2026-12-31T23:59:59Z");
const JAN_1_MIDNIGHT = new Date("2027-01-01T00:00:00Z");

/** The behaviour every `SpendLedger` must show, given a way to open an empty one. */
function spendLedgerContract(open: () => SpendLedger): void {
  it("reserves under the cap and refuses what would pass it without recording it", async () => {
    const ledger = open();
    await ledger.reserve({ key: "voice", costUsd: 9.5 }, MONTH_CAP_10);

    const fits = await ledger.reserve({ key: "voice", costUsd: 0.4 }, MONTH_CAP_10);
    const over = await ledger.reserve({ key: "voice", costUsd: 0.6 }, MONTH_CAP_10);

    expect(fits).toMatchObject({ status: "reserved", reservation: { key: "voice", costUsd: 0.4 } });
    expect(over.status).toBe("over_cap");
    expect(over.status === "over_cap" && over.spentUsd).toBeCloseTo(9.9, 9);
    expect(await ledger.spent("voice", "utc-month")).toBeCloseTo(9.9, 9);
  });

  it("gives a reservation back once, however often it is released", async () => {
    const ledger = open();
    await ledger.reserve({ key: "voice", costUsd: 4 }, MONTH_CAP_10);
    const second = await ledger.reserve({ key: "voice", costUsd: 3 }, MONTH_CAP_10);
    if (second.status !== "reserved") throw new Error("expected a reservation");

    await ledger.release(second.reservation.id);
    await ledger.release(second.reservation.id);
    await ledger.release("never-issued");

    expect(await ledger.spent("voice", "utc-month")).toBe(4);
  });

  it("counts a reservation in the UTC month of its time and starts January empty", async () => {
    const ledger = open();
    await ledger.reserve({ key: "voice", costUsd: 10, at: DEC_31_LAST_SECOND }, MONTH_CAP_10);
    const lateDecember = await ledger.reserve(
      { key: "voice", costUsd: 1, at: DEC_31_LAST_SECOND },
      MONTH_CAP_10,
    );
    const newYear = await ledger.reserve(
      { key: "voice", costUsd: 10, at: JAN_1_MIDNIGHT },
      MONTH_CAP_10,
    );

    expect(lateDecember.status).toBe("over_cap");
    expect(newYear.status).toBe("reserved");
    expect(await ledger.spent("voice", "utc-month", DEC_31_LAST_SECOND)).toBe(10);
    expect(await ledger.spent("voice", "utc-month", JAN_1_MIDNIGHT)).toBe(10);
    expect(await ledger.spent("voice", "utc-day", JAN_1_MIDNIGHT)).toBe(10);
  });

  it("keeps one cap per key", async () => {
    const ledger = open();
    await ledger.reserve({ key: "voice", costUsd: 10 }, MONTH_CAP_10);
    const other = await ledger.reserve({ key: "video", costUsd: 10 }, MONTH_CAP_10);
    expect(other.status).toBe("reserved");
  });

  it("fits three reservations of 0.1 under a cap of 0.3", async () => {
    const ledger = open();
    const cap = { capUsd: 0.3, period: "utc-day" } as const;
    const statuses: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      statuses.push((await ledger.reserve({ key: "k", costUsd: 0.1 }, cap)).status);
    }
    expect(statuses).toEqual(["reserved", "reserved", "reserved"]);
  });

  it("refuses a negative cost before touching the ledger", async () => {
    await expect(open().reserve({ key: "voice", costUsd: -1 }, MONTH_CAP_10)).rejects.toThrow(
      RangeError,
    );
  });
}

describe("SpendLedger contract: createMemorySpendLedger", () => {
  spendLedgerContract(() => createMemorySpendLedger());
});

describe.skipIf(NO_PG)("SpendLedger contract: PostgresSpendLedger", () => {
  spendLedgerContract(() => postgresLedger(freshSchemaName("spend")));
});

describe.skipIf(NO_PG)("PostgresSpendLedger against a real PostgreSQL", () => {
  it("never passes the cap when many processes reserve at once", async () => {
    const schema = freshSchemaName("spend_race");
    const ledgers = Array.from({ length: 20 }, () => postgresLedger(schema));
    // Each ledger migrates under a lock on first use; warm them all so the race is on the reservation.
    await Promise.all(ledgers.map((l) => l.spent("warm-up", "utc-month")));

    const results = await Promise.all(
      ledgers.map((l) => l.reserve({ key: "voice", costUsd: 1 }, MONTH_CAP_10)),
    );

    expect(results.filter((r) => r.status === "reserved")).toHaveLength(10);
    expect(await ledgers[0]?.spent("voice", "utc-month")).toBe(10);
  });

  it("keeps reservations for the next process", async () => {
    const schema = freshSchemaName("spend_restart");
    const before = new PostgresSpendLedger({ connectionString: PG_URL, schemaName: schema });
    await before.reserve({ key: "voice", costUsd: 6 }, MONTH_CAP_10);
    await before.dispose();

    const after = postgresLedger(schema);
    expect((await after.reserve({ key: "voice", costUsd: 6 }, MONTH_CAP_10)).status).toBe(
      "over_cap",
    );
  });

  it("writes to the table it was named, with the tags", async () => {
    const schema = freshSchemaName("spend_table");
    const ledger = postgresLedger(schema, "video_spend");
    await ledger.reserve({ key: "fal", costUsd: 2, tags: { project: "p1" } }, MONTH_CAP_10);

    const { rows } = await adminQuery(
      `SELECT spend_key, cost_usd::float8 AS cost, tags FROM "${schema}".video_spend`,
    );
    expect(rows).toEqual([{ spend_key: "fal", cost: 2, tags: { project: "p1" } }]);
    expect(await postgresLedger(schema).spent("fal", "utc-month")).toBe(0);
  });
});

describe("PostgresSpendLedger without a database", () => {
  it.each([
    "Spend",
    "spend-ledger",
    "pg_spend",
    "",
    "a".repeat(49),
  ])("refuses the table name %j", (table) => {
    expect(() => new PostgresSpendLedger({ connectionString: UNREACHABLE_URL, table })).toThrow(
      ConfigurationError,
    );
  });

  it("rejects a reservation it cannot record with a PostgresStorageError", async () => {
    const ledger = new PostgresSpendLedger({ connectionString: UNREACHABLE_URL });
    await expect(ledger.reserve({ key: "voice", costUsd: 1 }, MONTH_CAP_10)).rejects.toBeInstanceOf(
      PostgresStorageError,
    );
  });
});
