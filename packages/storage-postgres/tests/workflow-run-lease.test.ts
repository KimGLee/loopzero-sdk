/** Leased durable workflow runs against a real PostgreSQL, each worker on its own connection. */
import { fn, Workflow, type WorkflowSnapshotStore } from "loopzero-sdk/workflow";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { PostgresWorkflowSnapshotStore } from "../src/index.js";
import { dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

const LEASE_MS = 300;
const WAIT = { timeout: 15_000 };

const opened: PostgresWorkflowSnapshotStore[] = [];

function storeIn(schemaName: string): PostgresWorkflowSnapshotStore {
  const store = new PostgresWorkflowSnapshotStore({ connectionString: PG_URL, schemaName });
  opened.push(store);
  return store;
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.dispose()));
});
afterAll(dropCreatedSchemas);

/** The store as a worker that stopped renewing sees it: a killed or frozen process. */
function frozen(store: PostgresWorkflowSnapshotStore): WorkflowSnapshotStore {
  return {
    save: (s) => store.save(s),
    load: (id) => store.load(id),
    delete: (id) => store.delete(id),
    list: (name) => store.list(name),
    appendHistory: (e) => store.appendHistory(e),
    history: (id) => store.history(id),
    leases: { ...store.leases, renew: async () => true },
  };
}

function deploy(store: WorkflowSnapshotStore, calls: string[], stuck?: string) {
  const step = (id: string) =>
    fn<string, string>(id, async (input) => {
      calls.push(id);
      return stuck === id ? new Promise<string>(() => {}) : `${input}>${id}`;
    });
  return Workflow.create<string, string>({
    name: "deploy",
    persistence: { backend: "store", store, durability: "step", leaseMs: LEASE_MS },
  })
    .then<string>(step("build"))
    .then<string>(step("ship"))
    .commit();
}

describe.skipIf(NO_PG)("workflow run leases against a real PostgreSQL", () => {
  it("runs each remaining step once when two workers recover a dead one's run", async () => {
    const schema = freshSchemaName("workflow_lease");
    const calls: string[] = [];
    void deploy(frozen(storeIn(schema)), calls, "ship").run("v1", { runId: "r1" });
    await vi.waitFor(() => expect(calls).toEqual(["build", "ship"]), WAIT);
    const [first, second] = [storeIn(schema), storeIn(schema)];
    await vi.waitFor(async () => expect(await first.leases.expired(["r1"])).toEqual(["r1"]), WAIT);
    calls.length = 0;

    const both = await Promise.all([
      deploy(first, calls).recover(),
      deploy(second, calls).recover(),
    ]);

    expect(both.flat()).toMatchObject([
      { runId: "r1", run: { status: "completed", output: "v1>build>ship" } },
    ]);
    expect(calls).toEqual(["ship"]);
    expect(await first.load("r1")).toBeUndefined();
  });

  it("refuses a write whose lease expired or was taken", async () => {
    const store = storeIn(freshSchemaName("workflow_fence"));
    const snapshot = {
      _schemaVersion: 3 as const,
      status: "running" as const,
      runId: "r1",
      workflowName: "deploy",
      currentStepId: "build",
      stepResults: [],
      accumulatedInput: "old",
      suspendedAt: 1,
    };
    await store.leases.claim("r1", "old", 50);
    await vi.waitFor(async () => expect(await store.leases.expired(["r1"])).toEqual(["r1"]), WAIT);

    const afterExpiry = await store.leases.save(snapshot, "old");
    const taken = await store.leases.claim("r1", "new", 60_000);
    const newer = await store.leases.save({ ...snapshot, accumulatedInput: "new" }, "new");
    const afterTakeover = await store.leases.save(snapshot, "old");

    expect([afterExpiry, taken, newer, afterTakeover]).toEqual([false, true, true, false]);
    expect(await store.leases.renew("r1", "old", 60_000)).toBe(false);
    expect(await store.leases.delete("r1", "old")).toBe(false);
    expect((await store.load("r1"))?.accumulatedInput).toBe("new");
  });

  it("gives a run to one of two workers that claim it at once", async () => {
    const schema = freshSchemaName("workflow_claim");
    const [first, second] = [storeIn(schema), storeIn(schema)];

    const claims = await Promise.all([
      first.leases.claim("r1", "a", 60_000),
      second.leases.claim("r1", "b", 60_000),
    ]);

    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it("is free again once the holder releases it", async () => {
    const store = storeIn(freshSchemaName("workflow_release"));
    await store.leases.claim("r1", "a", 60_000);
    await store.leases.release("r1", "a");

    expect(await store.leases.claim("r1", "b", 60_000)).toBe(true);
  });
});
