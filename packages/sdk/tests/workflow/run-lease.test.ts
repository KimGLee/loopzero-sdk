/** Leased durable runs: one worker at a time, taken over by another when the first one dies. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetSnapshotStoresForTests,
  InMemoryWorkflowSnapshotStore,
} from "../../src/internal/workflow/snapshot-store.js";
import {
  fn,
  Workflow,
  WorkflowAlreadyRunningError,
  type WorkflowSnapshotStore,
} from "../../src/workflow.js";

const LEASE_MS = 60;
const WAIT = { timeout: 10_000 };

afterEach(() => __resetSnapshotStoresForTests());

/** Steps that count their calls; a `stuck` worker never gets out of the step it names. */
function worker(
  store: WorkflowSnapshotStore,
  calls: string[],
  opts: { stuck?: string; fail?: string } = {},
) {
  const step = (id: string) =>
    fn<string, string>(id, async (input) => {
      calls.push(id);
      if (opts.stuck === id) return new Promise<string>(() => {});
      if (opts.fail === id) throw new Error(`${id} failed`);
      return `${input}>${id}`;
    });
  return Workflow.create<string, string>({
    name: "deploy",
    persistence: { backend: "store", store, durability: "step", leaseMs: LEASE_MS },
  })
    .then<string>(step("build"))
    .then<string>(step("test"))
    .then<string>(step("ship"))
    .commit();
}

/** The store as a worker that stopped renewing sees it: a killed or frozen process. */
function frozen(store: InMemoryWorkflowSnapshotStore): WorkflowSnapshotStore {
  const { leases } = store;
  return {
    save: (s) => store.save(s),
    load: (id) => store.load(id),
    delete: (id) => store.delete(id),
    list: (name) => store.list(name),
    appendHistory: (e) => store.appendHistory(e),
    history: (id) => store.history(id),
    leases: { ...leases, renew: async () => true },
  };
}

function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A worker whose "build" and "test" end only when the test says so. */
function lateWorker(store: WorkflowSnapshotStore) {
  const build = deferred();
  const test = deferred();
  const calls: string[] = [];
  const undone: string[] = [];
  const run = Workflow.create<string, string>({
    name: "deploy",
    persistence: { backend: "store", store, durability: "step", leaseMs: LEASE_MS },
  })
    .then<string>(
      fn<string, string>(
        "build",
        () => {
          calls.push("build");
          return build.promise;
        },
        { compensate: () => void undone.push("build") },
      ),
    )
    .then<string>(
      fn<string, string>("test", () => {
        calls.push("test");
        return test.promise;
      }),
    )
    .then<string>(fn<string, string>("ship", async (input) => input))
    .commit()
    .run("v1", { runId: "r1" });
  return { build, test, calls, undone, run };
}

/** Another worker recovers "r1" once its lease ended, and stays in "ship". */
async function takeOver(store: InMemoryWorkflowSnapshotStore, calls: string[]): Promise<void> {
  await vi.waitFor(async () => expect(await store.leases.expired(["r1"])).toEqual(["r1"]), WAIT);
  void worker(store, calls, { stuck: "ship" }).recover();
  await vi.waitFor(() => expect(calls).toContain("ship"), WAIT);
}

describe("workflow run lease", () => {
  it("completes a run whose worker died in its first step", async () => {
    const store = new InMemoryWorkflowSnapshotStore();
    const calls: string[] = [];
    void worker(frozen(store), calls, { stuck: "build" }).run("v1", { runId: "r1" });
    await vi.waitFor(() => expect(calls).toEqual(["build"]), WAIT);
    const other = worker(store, calls);

    const recovered = await vi.waitFor(async () => {
      const found = await other.recover();
      expect(found).toHaveLength(1);
      return found;
    }, WAIT);

    expect(recovered).toMatchObject([
      { runId: "r1", run: { status: "completed", output: "v1>build>test>ship" } },
    ]);
    expect(calls).toEqual(["build", "build", "test", "ship"]);
    expect(await store.list()).toEqual([]);
  });

  it("does not repeat the steps that had completed", async () => {
    const store = new InMemoryWorkflowSnapshotStore();
    const calls: string[] = [];
    void worker(frozen(store), calls, { stuck: "ship" }).run("v1", { runId: "r1" });
    await vi.waitFor(() => expect(calls).toContain("ship"), WAIT);
    calls.length = 0;
    const other = worker(store, calls);

    await vi.waitFor(async () => expect(await other.recover()).toHaveLength(1), WAIT);

    expect(calls).toEqual(["ship"]);
  });

  it("runs each remaining step once when two workers recover together", async () => {
    const store = new InMemoryWorkflowSnapshotStore();
    const calls: string[] = [];
    void worker(frozen(store), calls, { stuck: "test" }).run("v1", { runId: "r1" });
    await vi.waitFor(() => expect(calls).toContain("test"), WAIT);
    calls.length = 0;
    await vi.waitFor(async () => expect(await store.leases.expired(["r1"])).toEqual(["r1"]), WAIT);

    const both = await Promise.all([
      worker(store, calls).recover(),
      worker(store, calls).recover(),
    ]);

    expect(both.flat()).toHaveLength(1);
    expect(calls).toEqual(["test", "ship"]);
  });

  it("leaves a run that another worker is still renewing", async () => {
    const store = new InMemoryWorkflowSnapshotStore();
    const calls: string[] = [];
    void worker(store, calls, { stuck: "build" }).run("v1", { runId: "r1" });
    await vi.waitFor(() => expect(calls).toEqual(["build"]), WAIT);
    // Longer than the lease: only a renewed one still holds here.
    await new Promise((r) => setTimeout(r, LEASE_MS * 4));
    const other = worker(store, calls);

    const recovered = await other.recover();

    expect(recovered).toEqual([]);
    await expect(Workflow.resume({ workflow: other, runId: "r1" })).rejects.toBeInstanceOf(
      WorkflowAlreadyRunningError,
    );
  });

  it("does not run a failed run again", async () => {
    const store = new InMemoryWorkflowSnapshotStore();
    const calls: string[] = [];
    const failed = await worker(store, calls, { fail: "test" }).run("v1", { runId: "r1" });
    await new Promise((r) => setTimeout(r, LEASE_MS * 2));

    const recovered = await worker(store, calls).recover();

    expect(failed.status).toBe("failed");
    expect(recovered).toEqual([]);
    expect(await store.list()).toHaveLength(1);
  });

  it("refuses the checkpoint of a worker whose lease another one took", async () => {
    const store = new InMemoryWorkflowSnapshotStore();
    const late = lateWorker(frozen(store));
    const calls: string[] = [];
    await takeOver(store, calls);

    late.build.resolve("late");
    const run = await late.run;

    expect(run).toMatchObject({ status: "failed", error: { name: "WorkflowLeaseLostError" } });
    expect(await store.load("r1")).toMatchObject({
      status: "running",
      accumulatedInput: "v1>build>test",
    });
    expect(late.calls).toEqual(["build"]);
  });

  it("does not compensate in a worker whose lease another one took", async () => {
    const store = new InMemoryWorkflowSnapshotStore();
    let awake = false;
    const view: WorkflowSnapshotStore = {
      ...frozen(store),
      leases: {
        ...store.leases,
        renew: async (...args) => !awake || store.leases.renew(...args),
      },
    };
    const late = lateWorker(view);
    late.build.resolve("built");
    await vi.waitFor(() => expect(late.calls).toEqual(["build", "test"]), WAIT);
    await takeOver(store, []);

    awake = true;
    late.test.reject(new Error("test failed"));
    const run = await late.run;

    expect(run).toMatchObject({ status: "failed", error: { name: "WorkflowLeaseLostError" } });
    expect(late.undone).toEqual([]);
    expect((await store.load("r1"))?.status).toBe("running");
  });

  it("keeps the checkpoint of a live run when a resume of it is refused", async () => {
    const dir = await mkdtemp(join(tmpdir(), "run-lease-"));
    const calls: string[] = [];
    const live = Workflow.create<string, string>({
      name: "deploy",
      persistence: { backend: "json", dir, durability: "step" },
    })
      .then<string>(
        fn<string, string>("build", (input) => {
          calls.push(input);
          return new Promise<string>(() => {});
        }),
      )
      .commit();
    void live.run("v1", { runId: "r1" });
    await vi.waitFor(() => expect(calls).toEqual(["v1"]), WAIT);

    await expect(Workflow.resume({ workflow: live, runId: "r1" })).rejects.toBeInstanceOf(
      WorkflowAlreadyRunningError,
    );

    expect(await live.listRuns()).toMatchObject([{ runId: "r1", status: "running" }]);
    await rm(dir, { recursive: true });
  });

  it("keeps a resumed run stored until it completes", async () => {
    const store = new InMemoryWorkflowSnapshotStore();
    const build = (stuck: boolean, from: WorkflowSnapshotStore, seen: unknown[]) =>
      Workflow.create<string, string>({
        name: "approval",
        persistence: { backend: "store", store: from, durability: "step", leaseMs: LEASE_MS },
      })
        .suspend({ id: "approve", decision: "approved" })
        .then<string>(
          fn<string, string>("publish", async (input) => {
            seen.push(input);
            return stuck ? new Promise<string>(() => {}) : `published ${input}`;
          }),
        )
        .commit();
    const seen: unknown[] = [];
    await build(false, store, seen).run("draft", { runId: "r1" });
    void Workflow.resume({
      workflow: build(true, frozen(store), seen),
      runId: "r1",
      payload: { approved: true },
    });
    await vi.waitFor(() => expect(seen).toEqual(["draft"]), WAIT);
    const other = build(false, store, seen);

    const recovered = await vi.waitFor(async () => {
      const found = await other.recover();
      expect(found).toHaveLength(1);
      return found;
    }, WAIT);

    expect(recovered).toMatchObject([{ run: { status: "completed", output: "published draft" } }]);
  });

  it("reports a run this version of the workflow cannot continue", async () => {
    const store = new InMemoryWorkflowSnapshotStore();
    const calls: string[] = [];
    void worker(frozen(store), calls, { stuck: "test" }).run("v1", { runId: "r1" });
    await vi.waitFor(() => expect(calls).toContain("test"), WAIT);
    await vi.waitFor(async () => expect(await store.leases.expired(["r1"])).toEqual(["r1"]), WAIT);
    const renamed = Workflow.create<string, string>({
      name: "deploy",
      persistence: { backend: "store", store, durability: "step" },
    })
      .then<string>(fn<string, string>("compile", async (input) => input))
      .commit();

    const recovered = await renamed.recover();

    expect(recovered).toMatchObject([
      { runId: "r1", error: { name: "WorkflowResumeStepNotFoundError" } },
    ]);
    expect(await store.load("r1")).toBeDefined();
  });

  it.each([
    ["without step durability", { backend: "memory" as const }],
    [
      "on a store without leases",
      { backend: "json" as const, dir: "/tmp", durability: "step" as const },
    ],
  ])("refuses to recover %s", async (_label, persistence) => {
    const wf = Workflow.create({ name: "x", persistence })
      .then(fn("a", async () => 1))
      .commit();

    await expect(wf.recover()).rejects.toMatchObject({ code: "workflow_recover_unsupported" });
  });

  it("rejects a lease duration that is not a positive integer", () => {
    expect(() =>
      Workflow.create({ name: "x", persistence: { backend: "memory", leaseMs: 0 } }),
    ).toThrow(/leaseMs/);
  });
});
