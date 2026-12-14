/** Versioned migrations against a real PostgreSQL: applied once, refused when newer or drifted. */
import { afterAll, describe, expect, it } from "vitest";

import {
  PostgresSchemaDriftError,
  PostgresSchemaTooNewError,
  PostgresSessionStore,
  SUPPORTED_SCHEMA_VERSION,
} from "../src/index.js";
import { adminQuery, dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

afterAll(dropCreatedSchemas);

async function recordedVersions(
  schemaName: string,
): Promise<Array<{ version: number; name: string }>> {
  const { rows } = await adminQuery(
    `SELECT version, name FROM "${schemaName}".schema_migrations ORDER BY version`,
  );
  return rows as Array<{ version: number; name: string }>;
}

describe.skipIf(NO_PG)("schema migrations against a real PostgreSQL", () => {
  it("creates the schema and records every shipped migration on first use", async () => {
    const schemaName = freshSchemaName("fresh");
    const store = new PostgresSessionStore({ connectionString: PG_URL, schemaName });

    await store.readRecords("agent-a");
    await store.dispose();

    expect(await recordedVersions(schemaName)).toEqual([
      { version: 1, name: "session_records" },
      { version: 2, name: "session_owners" },
    ]);
    expect(SUPPORTED_SCHEMA_VERSION).toBe(2);
  });

  it("applies each migration once when many stores open a fresh schema at the same moment", async () => {
    const schemaName = freshSchemaName("race");
    const stores = Array.from(
      { length: 6 },
      () => new PostgresSessionStore({ connectionString: PG_URL, schemaName }),
    );

    await Promise.all(stores.map((s) => s.readRecords("agent-race")));
    for (const s of stores) await s.dispose();

    expect(await recordedVersions(schemaName)).toHaveLength(2);
  });

  it("refuses a schema written by a newer release with PostgresSchemaTooNewError", async () => {
    const schemaName = freshSchemaName("newer");
    const first = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    await first.appendRecords("agent-n", []);
    await first.readRecords("agent-n");
    await first.dispose();
    await adminQuery(
      `INSERT INTO "${schemaName}".schema_migrations (version, name) VALUES (99, 'from_the_future')`,
    );
    const store = new PostgresSessionStore({ connectionString: PG_URL, schemaName });

    const failure = await store.readRecords("agent-n").then(
      () => undefined,
      (err: unknown) => err,
    );
    await store.dispose();

    expect(failure).toBeInstanceOf(PostgresSchemaTooNewError);
    expect(failure).toMatchObject({
      schemaName,
      foundVersion: 99,
      supportedVersion: SUPPORTED_SCHEMA_VERSION,
      code: "postgres_schema_too_new",
      isRetryable: false,
    });
  });

  it("refuses a newer schema on append too, writing nothing", async () => {
    const schemaName = freshSchemaName("newer_append");
    const first = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    await first.readRecords("agent-n");
    await first.dispose();
    await adminQuery(
      `INSERT INTO "${schemaName}".schema_migrations (version, name) VALUES (${SUPPORTED_SCHEMA_VERSION + 1}, 'from_the_future')`,
    );
    const store = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    const record = {
      type: "user" as const,
      uuid: "n-0",
      parentUuid: null,
      sessionId: "s",
      timestamp: "2026-12-01T00:00:00.000Z",
    };

    await expect(store.appendRecords("agent-n", [record])).rejects.toBeInstanceOf(
      PostgresSchemaTooNewError,
    );
    await store.dispose();

    const { rows } = await adminQuery(
      `SELECT count(*)::int AS n FROM "${schemaName}".session_records`,
    );
    expect(rows[0]).toEqual({ n: 0 });
  });

  it("refuses a schema whose recorded migration name differs with PostgresSchemaDriftError", async () => {
    const schemaName = freshSchemaName("drift");
    const first = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
    await first.readRecords("agent-d");
    await first.dispose();
    await adminQuery(
      `UPDATE "${schemaName}".schema_migrations SET name = 'hand_edited' WHERE version = 1`,
    );
    const store = new PostgresSessionStore({ connectionString: PG_URL, schemaName });

    const failure = await store.readRecords("agent-d").then(
      () => undefined,
      (err: unknown) => err,
    );
    await store.dispose();

    expect(failure).toBeInstanceOf(PostgresSchemaDriftError);
    expect(failure).toMatchObject({
      version: 1,
      recordedName: "hand_edited",
      expectedName: "session_records",
    });
  });

  it("keeps two schemas of one database apart", async () => {
    const one = new PostgresSessionStore({
      connectionString: PG_URL,
      schemaName: freshSchemaName("one"),
    });
    const two = new PostgresSessionStore({
      connectionString: PG_URL,
      schemaName: freshSchemaName("two"),
    });
    const record = {
      type: "user" as const,
      uuid: "x-0",
      parentUuid: null,
      sessionId: "s",
      timestamp: "2026-12-01T00:00:00.000Z",
    };

    await one.appendRecords("same-agent", [record]);
    const seenByTwo = await two.readRecords("same-agent");
    await one.dispose();
    await two.dispose();

    expect(seenByTwo).toEqual([]);
  });
});
