/**
 * Backup and restore against a real PostgreSQL: every family is filled, written to a file, loaded
 * into a fresh schema, and read back through the stores themselves.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MemoryContext, RunUsageRecord, SDKAgent, SessionRecord } from "loopzero-sdk";
import { runExperiment, saveDataset } from "loopzero-sdk/eval";
import { afterAll, describe, expect, it } from "vitest";

import {
  backupPostgresStore,
  PostgresBackupFormatError,
  PostgresEvalStore,
  PostgresMemory,
  PostgresSchemaTooNewError,
  PostgresSessionStore,
  PostgresTargetNotEmptyError,
  PostgresTaskStore,
  PostgresUsageStore,
  restorePostgresStore,
} from "../src/index.js";
import { conceptEmbedder } from "./_concept-embedder.js";
import { adminQuery, dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
  await dropCreatedSchemas();
});

async function backupPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "loopzero-pg-backup-"));
  dirs.push(dir);
  return join(dir, "store.ndjson");
}

const ALICE: MemoryContext = { userId: "alice", tags: ["home"], metadata: { source: "test" } };

const RECORD: SessionRecord = {
  type: "user",
  uuid: "u-1",
  parentUuid: null,
  sessionId: "s",
  timestamp: "2026-12-01T00:00:00.000Z",
  message: { role: "user", content: [{ type: "text", text: 'quote " and \\ and naïve 🚀' }] },
} as SessionRecord;

const USAGE: RunUsageRecord = {
  runId: "run-b",
  agentId: "agent-b",
  model: "m",
  status: "finished",
  recordedAt: "2026-12-01T08:00:00.000Z",
  usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
};

/** Fill every family of `schemaName` and return what a reader should see after a restore. */
async function fill(schemaName: string) {
  const sessions = new PostgresSessionStore({ connectionString: PG_URL, schemaName });
  const memory = new PostgresMemory({
    connectionString: PG_URL,
    schemaName,
    embedder: conceptEmbedder(),
  });
  const usage = new PostgresUsageStore({ connectionString: PG_URL, schemaName });
  const tasks = new PostgresTaskStore({ connectionString: PG_URL, schemaName });
  await sessions.appendRecords("agent-b", [RECORD, { ...RECORD, uuid: "u-2", parentUuid: "u-1" }]);
  await sessions.writeOwner("agent-b", "owner-b");
  await memory.write("my car is red", ALICE);
  await memory.write("coffee at nine", ALICE);
  await usage.appendUsage(USAGE);
  const evals = new PostgresEvalStore({ connectionString: PG_URL, schemaName });
  await saveDataset(evals, "qa", [{ input: "a" }]);
  await runExperiment({
    ...EXPERIMENT,
    store: evals,
    agent: { agentId: "a", send: async () => ANSWERED } as unknown as SDKAgent,
  });
  await evals.dispose();
  await tasks.insert({
    id: "task-b",
    kind: "cron",
    state: "finished",
    submittedAt: 5,
    finishedAt: 9,
  });
  for (const s of [sessions, memory, usage, tasks]) await s.dispose();
}

const ANSWERED = { wait: async () => ({ status: "finished", result: "yes" }) };
const EXPERIMENT = {
  id: "e-b",
  name: "nightly",
  dataset: { name: "qa" },
  scorers: [() => ({ score: 1 })],
};

describe.skipIf(NO_PG)("backupPostgresStore and restorePostgresStore", () => {
  it("restores every family into a fresh schema, readable through the stores", async () => {
    const source = freshSchemaName("bk_src");
    const target = freshSchemaName("bk_dst");
    const filePath = await backupPath();
    await fill(source);

    const written = await backupPostgresStore({
      connectionString: PG_URL,
      schemaName: source,
      filePath,
    });
    const restored = await restorePostgresStore({
      connectionString: PG_URL,
      schemaName: target,
      filePath,
    });

    expect(written.rows).toEqual({
      session_records: 2,
      session_owners: 1,
      memory_facts: 2,
      memory_embeddings: 2,
      usage_records: 1,
      tasks: 1,
      eval_datasets: 1,
      eval_experiments: 1,
      eval_rows: 1,
    });
    expect(restored.rows).toEqual(written.rows);
    const sessions = new PostgresSessionStore({ connectionString: PG_URL, schemaName: target });
    const memory = new PostgresMemory({
      connectionString: PG_URL,
      schemaName: target,
      embedder: conceptEmbedder(),
    });
    const usage = new PostgresUsageStore({ connectionString: PG_URL, schemaName: target });
    const tasks = new PostgresTaskStore({ connectionString: PG_URL, schemaName: target });
    const evals = new PostgresEvalStore({ connectionString: PG_URL, schemaName: target });
    try {
      expect((await sessions.readRecords("agent-b")).map((r) => JSON.stringify(r))).toEqual([
        JSON.stringify(RECORD),
        JSON.stringify({ ...RECORD, uuid: "u-2", parentUuid: "u-1" }),
      ]);
      expect(await sessions.readOwner("agent-b")).toBe("owner-b");
      const recalled = await memory.recall("automobile", ALICE, 1);
      expect(recalled.map((f) => [f.content, f.metadata])).toEqual([
        ["my car is red", { source: "test" }],
      ]);
      expect(await usage.list()).toEqual([USAGE]);
      expect((await tasks.get("task-b"))?.finishedAt).toBe(9);
      expect(await evals.listExperiments()).toMatchObject([{ id: "e-b", datasetVersion: 1 }]);
      expect(await evals.listRows("e-b")).toMatchObject([{ input: "a", output: "yes" }]);
      // Sequences moved past the restored rows: a new append lands after them.
      await sessions.appendRecords("agent-b", [{ ...RECORD, uuid: "u-3", parentUuid: "u-2" }]);
      expect((await sessions.readRecords("agent-b")).map((r) => r.uuid)).toEqual([
        "u-1",
        "u-2",
        "u-3",
      ]);
    } finally {
      for (const s of [sessions, memory, usage, tasks, evals]) await s.dispose();
    }
  });

  it("backs up only the families a schema has, so a sessions-only restore needs no pgvector", async () => {
    const source = freshSchemaName("bk_sessions");
    const filePath = await backupPath();
    const sessions = new PostgresSessionStore({ connectionString: PG_URL, schemaName: source });
    await sessions.appendRecords("agent-s", [RECORD]);
    await sessions.dispose();

    const written = await backupPostgresStore({
      connectionString: PG_URL,
      schemaName: source,
      filePath,
    });

    expect(written.families).toEqual({ sessions: 2 });
    expect(written.rows).toEqual({ session_records: 1, session_owners: 0 });
  });

  it("refuses to restore over data, writing nothing", async () => {
    const source = freshSchemaName("bk_busy_src");
    const target = freshSchemaName("bk_busy_dst");
    const filePath = await backupPath();
    await fill(source);
    await backupPostgresStore({ connectionString: PG_URL, schemaName: source, filePath });
    const usage = new PostgresUsageStore({ connectionString: PG_URL, schemaName: target });
    await usage.appendUsage({ ...USAGE, runId: "already-here" });
    await usage.dispose();

    const failure = await restorePostgresStore({
      connectionString: PG_URL,
      schemaName: target,
      filePath,
    }).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(PostgresTargetNotEmptyError);
    expect(failure).toMatchObject({ occupied: "usage_records", code: "postgres_target_not_empty" });
    const { rows } = await adminQuery(`SELECT count(*)::int AS n FROM "${target}".session_records`);
    expect(rows[0]).toEqual({ n: 0 });
  });

  it("rolls back a restore of a truncated file, leaving the target empty", async () => {
    const source = freshSchemaName("bk_trunc_src");
    const target = freshSchemaName("bk_trunc_dst");
    const filePath = await backupPath();
    await fill(source);
    await backupPostgresStore({ connectionString: PG_URL, schemaName: source, filePath });
    const lines = (await readFile(filePath, "utf8")).trimEnd().split("\n");
    await writeFile(filePath, `${lines.slice(0, -1).join("\n")}\n`);

    const failure = await restorePostgresStore({
      connectionString: PG_URL,
      schemaName: target,
      filePath,
    }).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(PostgresBackupFormatError);
    expect((failure as Error).message).toContain("file ends without its end marker");
    const { rows } = await adminQuery(`SELECT count(*)::int AS n FROM "${target}".memory_facts`);
    expect(rows[0]).toEqual({ n: 0 });
  });

  it("refuses a file that is not a backup of this format", async () => {
    const filePath = await backupPath();
    await writeFile(filePath, '{"format":"something-else","formatVersion":1}\n');

    await expect(
      restorePostgresStore({
        connectionString: PG_URL,
        schemaName: freshSchemaName("bk_alien"),
        filePath,
      }),
    ).rejects.toMatchObject({ name: "PostgresBackupFormatError", lineNumber: 1 });
  });

  it("refuses a backup taken from a newer schema version", async () => {
    const filePath = await backupPath();
    await writeFile(
      filePath,
      `${JSON.stringify({
        format: "loopzero-storage-postgres-backup",
        formatVersion: 1,
        schemaName: "x",
        createdAt: "2026-12-01T00:00:00.000Z",
        families: { usage: 7 },
      })}\n{"end":true,"rows":0}\n`,
    );

    const failure = await restorePostgresStore({
      connectionString: PG_URL,
      schemaName: freshSchemaName("bk_newer"),
      filePath,
    }).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(PostgresSchemaTooNewError);
    expect(failure).toMatchObject({ family: "usage", foundVersion: 7 });
  });
});
