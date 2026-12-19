/**
 * `PostgresTaskStore` against the SDK's `TaskStore` contract. The contract cases run on the SDK's
 * `InMemoryTaskStore` too, so a behaviour the two engines disagree on fails here; ordering is the
 * one declared difference (`list` is newest first here, insertion order in memory).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { InvalidTaskIdError, Task, type TaskHandle, type TaskStore } from "loopzero-sdk";
import { InMemoryTaskStore, JsonFileTaskStore } from "loopzero-sdk/task-store";
import pg from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";

import { PostgresStorageError, PostgresTaskStore } from "../src/index.js";
import { adminQuery, dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

const stores: PostgresTaskStore[] = [];
const dirs: string[] = [];
afterAll(async () => {
  for (const s of stores.splice(0)) await s.dispose();
  await dropCreatedSchemas();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "task-store-parity-"));
  dirs.push(dir);
  return dir;
}

async function waitFor(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  // Under vitest's 5 s test timeout, so a miss fails with this message rather than a timeout.
  const deadline = Date.now() + 3_000;
  while (!(await condition())) {
    if (Date.now() >= deadline) throw new Error(`never happened within 3s: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** What every store's `subscribeCancelRequests` must do, given two views of one store. */
function cancelRequestCases(open: () => { writer: TaskStore; watcher: TaskStore }): void {
  it("tells a subscriber when update sets cancelRequested on a running task", async () => {
    const { writer, watcher } = open();
    await writer.insert(handle("c-1", { state: "running" }));
    await writer.insert(handle("c-1-later", { state: "running" }));
    const heard: string[] = [];
    const errors: Error[] = [];
    const unsubscribe = watcher.subscribeCancelRequests?.(
      (id) => heard.push(id),
      (e) => errors.push(e),
    );
    await writer.update("c-1", (h) => ({ ...h, cancelRequested: true }));
    // A store may report requests already pending when it starts listening, so the first one
    // could arrive that way. Only one written after it was heard proves live delivery.
    await waitFor(() => heard.includes("c-1"), "the subscriber heard of the first request");

    await writer.update("c-1-later", (h) => ({ ...h, cancelRequested: true }));

    await waitFor(() => heard.includes("c-1-later"), "the subscriber heard of the later request");
    unsubscribe?.();
    expect(errors).toEqual([]);
  });

  it("stops telling a subscriber once it unsubscribed", async () => {
    const { writer, watcher } = open();
    await writer.insert(handle("c-2", { state: "running" }));
    const gone: string[] = [];
    const kept: string[] = [];
    const errors: Error[] = [];
    const unsubscribeGone = watcher.subscribeCancelRequests?.(
      (id) => gone.push(id),
      (e) => errors.push(e),
    );
    const unsubscribeKept = watcher.subscribeCancelRequests?.(
      (id) => kept.push(id),
      (e) => errors.push(e),
    );
    unsubscribeGone?.();

    await writer.update("c-2", (h) => ({ ...h, cancelRequested: true }));

    // The subscription still open is the proof the request was delivered at all.
    await waitFor(() => kept.includes("c-2"), "the remaining subscriber heard of the request");
    unsubscribeKept?.();
    expect(gone).toEqual([]);
    expect(errors).toEqual([]);
  });
}

describe("InMemoryTaskStore cancel requests", () => {
  cancelRequestCases(() => {
    const store = new InMemoryTaskStore();
    return { writer: store, watcher: store };
  });
});

describe("JsonFileTaskStore cancel requests", () => {
  cancelRequestCases(() => {
    const dir = tempDir();
    return { writer: new JsonFileTaskStore(dir), watcher: new JsonFileTaskStore(dir) };
  });
});

function handle(id: string, overrides: Partial<TaskHandle> = {}): TaskHandle {
  return { id, kind: "custom", state: "queued", submittedAt: 1_000, ...overrides };
}

function contractCases(open: () => TaskStore): void {
  it("hands back an inserted handle, and replaces it on a second insert", async () => {
    const store = open();
    await store.insert(handle("t-1", { meta: { b: 1, a: [true] } }));
    await store.insert(handle("t-1", { state: "running", startedAt: 1_010 }));

    expect(await store.get("t-1")).toEqual(handle("t-1", { state: "running", startedAt: 1_010 }));
  });

  it("applies update to the current handle and reports a missing id as undefined", async () => {
    const store = open();
    await store.insert(handle("t-2"));

    const next = await store.update("t-2", (h) => ({
      ...h,
      state: "finished",
      finishedAt: 2_000,
      result: { ok: 1 },
    }));

    expect(next).toEqual(
      handle("t-2", { state: "finished", finishedAt: 2_000, result: { ok: 1 } }),
    );
    expect(await store.get("t-2")).toEqual(next);
    expect(await store.update("t-missing", (h) => h)).toBeUndefined();
  });

  it("filters list by state, kind and submission time", async () => {
    const store = open();
    await store.insert(handle("a-1", { submittedAt: 1 }));
    await store.insert(handle("a-2", { submittedAt: 2, state: "running" }));
    await store.insert(handle("a-3", { submittedAt: 3, kind: "cron" }));

    const queuedOrRunning = await store.list({ state: ["queued", "running"], kind: "custom" });
    const window = await store.list({ submittedAfter: 1, submittedBefore: 3 });

    expect(queuedOrRunning.map((h) => h.id).sort()).toEqual(["a-1", "a-2"]);
    expect(window.map((h) => h.id)).toEqual(["a-2"]);
  });

  it("deletes a handle once, reporting the second delete as false", async () => {
    const store = open();
    await store.insert(handle("d-1"));

    expect(await store.delete("d-1")).toBe(true);
    expect(await store.delete("d-1")).toBe(false);
    expect(await store.get("d-1")).toBeUndefined();
  });

  it("evicts only terminal handles that ended before the cutoff", async () => {
    const store = open();
    await store.insert(handle("e-old", { state: "finished", finishedAt: 100 }));
    await store.insert(handle("e-new", { state: "error", erroredAt: 900 }));
    await store.insert(handle("e-live", { state: "running" }));

    expect(await store.evictTerminalOlderThan(500)).toBe(1);
    expect(await store.get("e-old")).toBeUndefined();
    expect((await store.get("e-new"))?.state).toBe("error");
    expect((await store.get("e-live"))?.state).toBe("running");
  });

  it("rejects an id outside the task-id grammar with InvalidTaskIdError", async () => {
    const store = open();

    await expect(store.get("../etc")).rejects.toBeInstanceOf(InvalidTaskIdError);
    await expect(store.insert(handle("Upper"))).rejects.toBeInstanceOf(InvalidTaskIdError);
    await expect(store.insertIfAbsent?.(handle("Upper"))).rejects.toBeInstanceOf(
      InvalidTaskIdError,
    );
  });

  it("insertIfAbsent stores a new id and hands back the stored handle for a taken one", async () => {
    const store = open();

    const first = await store.insertIfAbsent?.(handle("i-1", { meta: { via: "first" } }));
    const second = await store.insertIfAbsent?.(handle("i-1", { meta: { via: "second" } }));

    expect(first).toEqual({ inserted: true, handle: handle("i-1", { meta: { via: "first" } }) });
    expect(second).toEqual({ inserted: false, handle: handle("i-1", { meta: { via: "first" } }) });
    expect(await store.get("i-1")).toEqual(handle("i-1", { meta: { via: "first" } }));
  });
}

/** Two store instances over one backing store, the way two processes would open it. */
function sharedAdmissionCases(openPair: () => [TaskStore, TaskStore]): void {
  it("admits one of several concurrent insertIfAbsent calls for one id", async () => {
    const [a, b] = openPair();

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        (i % 2 === 0 ? a : b).insertIfAbsent?.(handle("race-1", { meta: { caller: i } })),
      ),
    );

    const winners = results.filter((result) => result?.inserted === true);
    expect(winners).toHaveLength(1);
    for (const result of results) expect(result?.handle).toEqual(winners[0]?.handle);
  });
}

describe("JsonFileTaskStore contract cases", () => {
  contractCases(() => new JsonFileTaskStore(tempDir()));
});

describe("JsonFileTaskStore shared admission", () => {
  sharedAdmissionCases(() => {
    const dir = tempDir();
    return [new JsonFileTaskStore(dir), new JsonFileTaskStore(dir)];
  });
});

describe("InMemoryTaskStore contract cases", () => {
  contractCases(() => new InMemoryTaskStore());
});

function postgresStore(schemaName = freshSchemaName("tasks")): PostgresTaskStore {
  const store = new PostgresTaskStore({ connectionString: PG_URL, schemaName });
  stores.push(store);
  return store;
}

describe.skipIf(NO_PG)("PostgresTaskStore cancel requests", () => {
  cancelRequestCases(() => {
    const schemaName = freshSchemaName("tasks_cancel");
    return { writer: postgresStore(schemaName), watcher: postgresStore(schemaName) };
  });

  /** Sessions whose last statement was the sweep of `schemaName`'s pending cancel requests. */
  async function listeningSessions(schemaName: string): Promise<number[]> {
    const { rows } = await adminQuery(
      "SELECT pid FROM pg_stat_activity WHERE pid <> pg_backend_pid() " +
        "AND query LIKE $1 AND query LIKE '%cancelRequested%'",
      [`%${schemaName}%`],
    );
    return (rows as Array<{ pid: number }>).map((r) => r.pid);
  }

  it("reports a lost listening connection and keeps delivering after it reconnects", async () => {
    const schemaName = freshSchemaName("tasks_relisten");
    const writer = postgresStore(schemaName);
    const watcher = postgresStore(schemaName);
    await writer.insert(handle("before", { state: "running" }));
    await writer.insert(handle("after", { state: "running" }));
    const heard: string[] = [];
    const errors: Error[] = [];
    const unsubscribe = watcher.subscribeCancelRequests(
      (id) => heard.push(id),
      (e) => errors.push(e),
    );
    await writer.update("before", (h) => ({ ...h, cancelRequested: true }));
    await waitFor(() => heard.includes("before"), "the first request was heard");
    // The listening session's last statement is its sweep of the schema's pending requests.
    const listening = await listeningSessions(schemaName);
    expect(listening).toHaveLength(1);

    await adminQuery("SELECT pg_terminate_backend($1)", [listening[0]]);

    await waitFor(() => errors.length > 0, "the lost connection was reported");
    expect(errors[0]).toBeInstanceOf(PostgresStorageError);
    expect((errors[0] as PostgresStorageError).operation).toBe("listenTask");
    await writer.update("after", (h) => ({ ...h, cancelRequested: true }));
    await waitFor(() => heard.includes("after"), "a request after the reconnect was heard");
    unsubscribe();
  });

  it("gives its connection back to the pool when the subscriber unsubscribes", async () => {
    const schemaName = freshSchemaName("tasks_unlisten");
    const pool = new pg.Pool({ connectionString: PG_URL });
    const store = new PostgresTaskStore({ pool, schemaName });
    await store.insert(handle("one", { state: "running", cancelRequested: true }));
    const heard: string[] = [];
    const errors: Error[] = [];
    const unsubscribe = store.subscribeCancelRequests(
      (id) => heard.push(id),
      (e) => errors.push(e),
    );
    await waitFor(() => heard.includes("one"), "the pending request was swept");
    expect(pool.totalCount - pool.idleCount).toBe(1);

    unsubscribe();

    await waitFor(() => pool.idleCount === pool.totalCount, "every client is back in the pool");
    expect(errors).toEqual([]);
    await pool.end();
  });

  it("stops a task that never emits when a registry in another process cancels it", async () => {
    const schemaName = freshSchemaName("tasks_remote");
    // Two copies of the SDK module, as two processes each load their own, sharing one schema.
    vi.resetModules();
    const owner = (await import("loopzero-sdk")).Task;
    vi.resetModules();
    const other = (await import("loopzero-sdk")).Task;
    owner.configure({ customStore: postgresStore(schemaName) });
    other.configure({ customStore: postgresStore(schemaName) });
    await owner.submit(
      "custom",
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve("stopped"), { once: true });
        }),
      { id: "quiet" },
    );
    await waitFor(async () => (await owner.get("quiet"))?.state === "running", "the task started");
    const events: string[] = [];
    const reading = (async () => {
      for await (const event of owner.subscribe("quiet")) events.push(event.type);
    })();

    await other.cancel("quiet");

    await waitFor(
      async () => (await owner.get("quiet"))?.state === "cancelled",
      "the owner cancelled the task",
    );
    await reading;
    expect(events).toEqual(["submitted", "started", "cancelled"]);
  });
});

describe.skipIf(NO_PG)("PostgresTaskStore shared admission", () => {
  sharedAdmissionCases(() => {
    const schemaName = freshSchemaName("tasks_admit");
    return [postgresStore(schemaName), postgresStore(schemaName)];
  });
});

describe.skipIf(NO_PG)("PostgresTaskStore contract cases", () => {
  contractCases(() => postgresStore());

  it("lists newest first, so the oldest of a page is the next page's cursor", async () => {
    const store = postgresStore();
    for (let i = 1; i <= 5; i++) await store.insert(handle(`p-${i}`, { submittedAt: i }));

    const first = await store.list({ limit: 2 });
    const second = await store.list({ limit: 2, submittedBefore: first.at(-1)?.submittedAt });

    expect(first.map((h) => h.id)).toEqual(["p-5", "p-4"]);
    expect(second.map((h) => h.id)).toEqual(["p-3", "p-2"]);
  });

  it("loses no write when two stores update the same task at once", async () => {
    const schemaName = freshSchemaName("tasks_race");
    const a = postgresStore(schemaName);
    const b = postgresStore(schemaName);
    await a.insert(handle("race", { meta: { hits: 0 } }));
    const bump = (h: TaskHandle): TaskHandle => ({
      ...h,
      meta: { hits: Number(h.meta?.hits) + 1 },
    });

    await Promise.all(
      Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? a : b).update("race", bump)),
    );

    expect((await a.get("race"))?.meta).toEqual({ hits: 20 });
  });

  it("is shared by two stores, as two processes' registries would share it", async () => {
    const schemaName = freshSchemaName("tasks_shared");
    await postgresStore(schemaName).insert(handle("shared-1"));

    expect((await postgresStore(schemaName).get("shared-1"))?.id).toBe("shared-1");
  });

  it("backs Task.submit when passed as a custom task store", async () => {
    const store = postgresStore();
    Task.configure({ customStore: store });

    const submitted = await Task.submit("custom", async () => "stored in postgres");
    const deadline = Date.now() + 5_000;
    let row = await store.get(submitted.id);
    while (row?.state !== "finished" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
      row = await store.get(submitted.id);
    }

    expect(row).toMatchObject({
      id: submitted.id,
      state: "finished",
      result: "stored in postgres",
    });
  });
});
