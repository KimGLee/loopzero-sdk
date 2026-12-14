/**
 * Forking a session inside PostgreSQL: the copy is a new agent's history, the source is never
 * written, and a target that already has history is refused rather than appended to.
 */
import type { SessionRecord } from "loopzero-sdk";
import { SessionForkError } from "loopzero-sdk";
import { afterAll, describe, expect, it } from "vitest";

import { PostgresSessionStore } from "../src/index.js";
import { dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

afterAll(async () => {
  await dropCreatedSchemas();
});

function turn(uuid: string, parentUuid: string | null, timestamp: string): SessionRecord {
  return {
    type: "user",
    uuid,
    parentUuid,
    sessionId: "fork-source",
    timestamp,
    message: { role: "user", content: [{ type: "text", text: `message ${uuid}` }] },
  };
}

const SOURCE: readonly SessionRecord[] = [
  turn("a", null, "2026-12-01T00:00:00.000Z"),
  turn("b", "a", "2026-12-02T00:00:00.000Z"),
  turn("c", "b", "2026-12-03T00:00:00.000Z"),
  turn("d", "c", "2026-12-04T00:00:00.000Z"),
];

describe.skipIf(NO_PG)("PostgresSessionStore.forkRecords", () => {
  it("postgres session store forks records before a given index without touching the source", async () => {
    const store = new PostgresSessionStore({
      connectionString: PG_URL,
      schemaName: freshSchemaName("fork"),
    });
    try {
      await store.appendRecords("source", SOURCE);

      const result = await store.forkRecords("source", "copy", { beforeRecordIndex: 2 });

      expect(result).toEqual({ copied: 2 });
      expect((await store.readRecords("copy")).map((r) => r.uuid)).toEqual(["a", "b"]);
      expect(await store.readRecords("source")).toEqual(SOURCE);
    } finally {
      await store.dispose();
    }
  });

  it("refuses a target that already has records and leaves both sessions as they were", async () => {
    const store = new PostgresSessionStore({
      connectionString: PG_URL,
      schemaName: freshSchemaName("fork"),
    });
    try {
      await store.appendRecords("source", SOURCE);
      await store.appendRecords("taken", [turn("z", null, "2026-12-05T00:00:00.000Z")]);

      const refusal = await store.forkRecords("source", "taken").catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(SessionForkError);
      expect((refusal as SessionForkError).code).toBe("session_fork_target_exists");
      expect((await store.readRecords("taken")).map((r) => r.uuid)).toEqual(["z"]);
      expect(await store.readRecords("source")).toEqual(SOURCE);
    } finally {
      await store.dispose();
    }
  });

  it("keeps a filtered copy a valid chain by linking each record to its nearest kept ancestor", async () => {
    const store = new PostgresSessionStore({
      connectionString: PG_URL,
      schemaName: freshSchemaName("fork"),
    });
    try {
      await store.appendRecords("source", SOURCE);

      await store.forkRecords("source", "copy", { filter: { recordIds: ["a", "c"] } });

      const copy = await store.readRecords("copy");
      expect(copy.map((r) => [r.uuid, r.parentUuid])).toEqual([
        ["a", null],
        ["c", "a"],
      ]);
    } finally {
      await store.dispose();
    }
  });
});
