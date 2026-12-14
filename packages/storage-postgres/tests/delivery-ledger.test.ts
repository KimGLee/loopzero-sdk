/** `PostgresDeliveryLedger` against a real PostgreSQL: one claim per key, shared by every process. */
import { afterAll, describe, expect, it } from "vitest";

import { PostgresDeliveryLedger, PostgresStorageError } from "../src/index.js";
import {
  adminQuery,
  dropCreatedSchemas,
  freshSchemaName,
  NO_PG,
  PG_URL,
  UNREACHABLE_URL,
} from "./_postgres.js";

afterAll(dropCreatedSchemas);

function ledgerIn(schemaName: string): PostgresDeliveryLedger {
  return new PostgresDeliveryLedger({ connectionString: PG_URL, schemaName });
}

describe.skipIf(NO_PG)("PostgresDeliveryLedger against a real PostgreSQL", () => {
  it("trigger ignores a delivery id already claimed by a previous process", async () => {
    const schema = freshSchemaName("deliveries");
    const before = ledgerIn(schema);
    expect(await before.claim("delivery-1", 60_000)).toBe(true);
    await before.dispose();

    const after = ledgerIn(schema);
    try {
      expect(await after.claim("delivery-1", 60_000)).toBe(false);
    } finally {
      await after.dispose();
    }
  });

  it("lets exactly one of many concurrent claims of a key win", async () => {
    const schema = freshSchemaName("deliveries_race");
    const ledgers = Array.from({ length: 5 }, () => ledgerIn(schema));
    try {
      await ledgers[0]?.claim("warm-up", 60_000);
      const results = await Promise.all(ledgers.map((l) => l.claim("delivery-race", 60_000)));
      expect(results.filter(Boolean)).toHaveLength(1);
    } finally {
      await Promise.all(ledgers.map((l) => l.dispose()));
    }
  });

  it("takes over a claim whose window has passed", async () => {
    const schema = freshSchemaName("deliveries_expired");
    const ledger = ledgerIn(schema);
    try {
      await ledger.claim("delivery-old", 60_000);
      await adminQuery(
        `UPDATE "${schema}".delivery_claims SET expires_at = now() - interval '1 second'`,
      );
      expect(await ledger.claim("delivery-old", 60_000)).toBe(true);
    } finally {
      await ledger.dispose();
    }
  });

  it("claims a released key again", async () => {
    const ledger = ledgerIn(freshSchemaName("deliveries_release"));
    try {
      await ledger.claim("delivery-2", 60_000);
      await ledger.release("delivery-2");
      expect(await ledger.claim("delivery-2", 60_000)).toBe(true);
    } finally {
      await ledger.dispose();
    }
  });
});

describe("PostgresDeliveryLedger without a database", () => {
  it("refuses a window that is not positive", async () => {
    const ledger = new PostgresDeliveryLedger({ connectionString: UNREACHABLE_URL });
    await expect(ledger.claim("k", 0)).rejects.toThrow("ttlMs must be positive, got 0");
  });

  it("rejects a claim it cannot record with a PostgresStorageError", async () => {
    const ledger = new PostgresDeliveryLedger({ connectionString: UNREACHABLE_URL });
    try {
      await expect(ledger.claim("k", 1000)).rejects.toBeInstanceOf(PostgresStorageError);
    } finally {
      await ledger.dispose();
    }
  });
});
