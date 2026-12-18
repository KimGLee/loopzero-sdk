/**
 * A durable run (`durability: "step"`) that fails or is cancelled leaves its stored snapshot in that
 * terminal state, with the error the returned run carries, on every persistence backend. Before this,
 * the store kept the last `"running"` checkpoint and `listRuns()` reported the run as running forever.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import {
  __resetSnapshotStoresForTests,
  getSnapshotStoreFor,
  InMemoryWorkflowSnapshotStore,
} from "../../src/internal/workflow/snapshot-store.js";
import {
  fn,
  Workflow,
  type WorkflowHistoryEntry,
  type WorkflowPersistenceOptions,
  type WorkflowSnapshot,
  type WorkflowSnapshotListing,
  type WorkflowSnapshotStore,
} from "../../src/workflow.js";
import { removeTempDirRobust } from "../helpers/temp-workspace.js";

afterEach(() => __resetSnapshotStoresForTests());

/** A store without leases that serializes, as a database would, so nothing survives by reference. */
class SerializingStore implements WorkflowSnapshotStore {
  readonly rows = new Map<string, string>();
  readonly histories = new Map<string, string[]>();
  async save(snapshot: WorkflowSnapshot): Promise<void> {
    this.rows.set(snapshot.runId, JSON.stringify(snapshot));
  }
  async load(runId: string): Promise<WorkflowSnapshot | undefined> {
    const row = this.rows.get(runId);
    return row === undefined ? undefined : (JSON.parse(row) as WorkflowSnapshot);
  }
  async delete(runId: string): Promise<void> {
    this.rows.delete(runId);
  }
  async list(workflowName?: string): Promise<ReadonlyArray<WorkflowSnapshotListing>> {
    return [...this.rows.values()]
      .map((row) => JSON.parse(row) as WorkflowSnapshot)
      .filter((s) => workflowName === undefined || s.workflowName === workflowName)
      .map((s) => ({
        runId: s.runId,
        workflowName: s.workflowName,
        suspendedAt: s.suspendedAt,
        status: s.status ?? "suspended",
        currentStepId: s.currentStepId,
        ...(s.failedStepId !== undefined ? { failedStepId: s.failedStepId } : {}),
        ...(s.error !== undefined ? { error: s.error } : {}),
      }));
  }
  async appendHistory(entry: WorkflowHistoryEntry): Promise<void> {
    const list = this.histories.get(entry.runId) ?? [];
    list.push(JSON.stringify(entry));
    this.histories.set(entry.runId, list);
  }
  async history(runId: string): Promise<ReadonlyArray<WorkflowHistoryEntry>> {
    return (this.histories.get(runId) ?? []).map((raw) => JSON.parse(raw) as WorkflowHistoryEntry);
  }
}

type Backend = "memory" | "json" | "store without leases" | "store with leases";
const BACKENDS: ReadonlyArray<Backend> = [
  "memory",
  "json",
  "store without leases",
  "store with leases",
];

async function persistenceFor(backend: Backend): Promise<WorkflowPersistenceOptions> {
  switch (backend) {
    case "memory":
      return { backend: "memory", durability: "step", keepHistory: true };
    case "json": {
      const dir = await mkdtemp(join(tmpdir(), "wf-ended-"));
      onTestFinished(() => removeTempDirRobust(dir));
      return { backend: "json", dir, durability: "step", keepHistory: true };
    }
    case "store without leases":
      return { backend: "store", store: new SerializingStore(), durability: "step" };
    case "store with leases":
      return { backend: "store", store: new InMemoryWorkflowSnapshotStore(), durability: "step" };
  }
}

/** The workflow of the report: a step that waits for a person, then one that throws. */
function gateThenBoom(persistence: WorkflowPersistenceOptions) {
  return Workflow.create({ name: "fails", persistence })
    .then(
      fn("gate", async (_input, ctx) => {
        await ctx.suspend({ awaiting: "ok" });
        return "x";
      }),
    )
    .then(
      fn("boom", () => {
        throw new Error("render failed");
      }),
    )
    .commit();
}

/** Two steps; the second fails while `fail.now` is true. */
function draftThenRender(persistence: WorkflowPersistenceOptions, fail: { now: boolean }) {
  return Workflow.create<number, string>({ name: "render", persistence })
    .then(fn<number, number>("draft", async (n) => n + 1))
    .then(
      fn<number, string>("render", async (n) => {
        if (fail.now) throw new Error("render failed");
        return `rendered ${n}`;
      }),
    )
    .commit();
}

describe.each(BACKENDS)("an ended durable run on the %s backend", (backend) => {
  it("is stored as failed when a step throws after a resume", async () => {
    const persistence = await persistenceFor(backend);
    const wf = gateThenBoom(persistence);
    expect((await wf.run({}, { runId: "r1" })).status).toBe("suspended");

    const resumed = await Workflow.resume({ workflow: wf, runId: "r1", payload: {} });

    expect(resumed.status).toBe("failed");
    expect(await wf.listRuns()).toMatchObject([
      { runId: "r1", status: "failed", currentStepId: "gate" },
    ]);
    const stored = await getSnapshotStoreFor(wf.__options).load("r1");
    expect(stored).toMatchObject({ status: "failed", error: resumed.error });
    expect(stored?.error).toEqual({ name: "Error", message: "render failed" });
  });

  it("is stored as failed when a step throws in a run that never suspended", async () => {
    const persistence = await persistenceFor(backend);
    const wf = draftThenRender(persistence, { now: true });

    const run = await wf.run(1, { runId: "r2" });

    expect(run.status).toBe("failed");
    expect(await wf.listRuns()).toMatchObject([
      { runId: "r2", status: "failed", currentStepId: "draft" },
    ]);
    const stored = await getSnapshotStoreFor(wf.__options).load("r2");
    expect(stored?.error).toEqual(run.error);
  });

  it("is stored as cancelled when its signal aborts the run", async () => {
    const persistence = await persistenceFor(backend);
    const ac = new AbortController();
    const wf = Workflow.create<number, number>({ name: "cancels", persistence })
      .then(fn<number, number>("first", async (n) => n + 1))
      .then(
        fn<number, number>("second", async (n) => {
          ac.abort();
          return n + 1;
        }),
      )
      .then(fn<number, number>("third", async (n) => n + 1))
      .commit();

    const run = await wf.run(1, { runId: "r3", signal: ac.signal });

    expect(run.status).toBe("cancelled");
    expect(await wf.listRuns()).toMatchObject([
      { runId: "r3", status: "cancelled", currentStepId: "second" },
    ]);
    const stored = await getSnapshotStoreFor(wf.__options).load("r3");
    expect(stored?.error).toEqual(run.error);
  });

  it("names the step that failed and its error in the listing", async () => {
    const persistence = await persistenceFor(backend);
    const wf = gateThenBoom(persistence);
    await wf.run({}, { runId: "r6" });

    await Workflow.resume({ workflow: wf, runId: "r6", payload: {} });

    expect(await wf.listRuns()).toMatchObject([
      {
        runId: "r6",
        status: "failed",
        currentStepId: "gate",
        failedStepId: "boom",
        error: { name: "Error", message: "render failed" },
      },
    ]);
  });

  it("drops the failed step once a resume completes it", async () => {
    const persistence = await persistenceFor(backend);
    const fail = { now: true };
    const wf = Workflow.create<number, string>({ name: "render-late", persistence })
      .then(fn<number, number>("draft", async (n) => n + 1))
      .then(
        fn<number, number>("render", async (n) => {
          if (fail.now) throw new Error("render failed");
          return n;
        }),
      )
      .then(
        fn<number, string>("wait", async (n, ctx) => {
          await ctx.suspend({ awaiting: "ok" });
          return `done ${n}`;
        }),
      )
      .commit();
    await wf.run(1, { runId: "r7" });
    fail.now = false;

    await Workflow.resume({ workflow: wf, runId: "r7" });

    const [listed] = await wf.listRuns();
    expect(listed).toMatchObject({ runId: "r7", status: "suspended", currentStepId: "wait" });
    expect(listed).not.toHaveProperty("failedStepId");
    expect(listed).not.toHaveProperty("error");
  });

  it("can still be resumed from its last completed step after it failed", async () => {
    const persistence = await persistenceFor(backend);
    const fail = { now: true };
    const wf = draftThenRender(persistence, fail);
    expect((await wf.run(1, { runId: "r4" })).status).toBe("failed");
    fail.now = false;

    const resumed = await Workflow.resume<string>({ workflow: wf, runId: "r4" });

    expect(resumed).toMatchObject({ status: "completed", output: "rendered 2" });
    expect(await wf.listRuns()).toEqual([]);
  });
});

describe("an ended durable run and recovery", () => {
  it("recover does not take a run stored as failed", async () => {
    const store = new InMemoryWorkflowSnapshotStore();
    const persistence: WorkflowPersistenceOptions = {
      backend: "store",
      store,
      durability: "step",
      leaseMs: 20,
    };
    const wf = draftThenRender(persistence, { now: true });
    expect((await wf.run(1, { runId: "r5" })).status).toBe("failed");

    const recovered = await wf.recover();

    expect(recovered).toEqual([]);
    expect(await wf.listRuns()).toMatchObject([{ runId: "r5", status: "failed" }]);
  });
});

describe("a failed run under the default suspend durability", () => {
  it("leaves no snapshot that reads as running after a failed resume", async () => {
    const wf = gateThenBoom({ backend: "memory" });
    expect((await wf.run({}, { runId: "r6" })).status).toBe("suspended");

    const resumed = await Workflow.resume({ workflow: wf, runId: "r6", payload: {} });

    expect(resumed.status).toBe("failed");
    expect(await wf.listRuns()).toEqual([]);
  });
});
