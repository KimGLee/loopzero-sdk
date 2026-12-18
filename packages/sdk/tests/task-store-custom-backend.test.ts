/**
 * `Task.configure({ customStore })` (OC-131): the registry keeps its tasks in
 * a store the caller built, so a store shared by several processes (PostgreSQL) can back it.
 */
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetTaskRegistryForTests } from "../src/internal/task/registry.js";
import { InMemoryTaskStore } from "../src/internal/task/store.js";
import { Task } from "../src/task.js";
import type { TaskHandle, TaskStore } from "../src/types/task.js";

/** Delegates to the in-memory store and records every handle written, so the test sees the traffic. */
class ObservedTaskStore implements TaskStore {
  readonly written: TaskHandle[] = [];
  private readonly inner = new InMemoryTaskStore();

  async insert(handle: TaskHandle): Promise<void> {
    this.written.push(handle);
    await this.inner.insert(handle);
  }
  async update(id: string, mutate: (h: TaskHandle) => TaskHandle) {
    const next = await this.inner.update(id, mutate);
    if (next !== undefined) this.written.push(next);
    return next;
  }
  get(id: string) {
    return this.inner.get(id);
  }
  list(filter: Parameters<TaskStore["list"]>[0]) {
    return this.inner.list(filter);
  }
  delete(id: string) {
    return this.inner.delete(id);
  }
  evictTerminalOlderThan(epochMs: number) {
    return this.inner.evictTerminalOlderThan(epochMs);
  }
}

async function waitForState(id: string, state: TaskHandle["state"]): Promise<TaskHandle> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const handle = await Task.get(id);
    if (handle?.state === state) return handle;
    if (Date.now() > deadline) {
      throw new Error(`task ${id} never reached "${state}" (last: ${handle?.state ?? "missing"})`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("Task.configure with a custom store", () => {
  beforeEach(() => __resetTaskRegistryForTests());
  afterEach(() => __resetTaskRegistryForTests());

  it("runs concurrent submissions with the same id only once (D367, #172)", async () => {
    class DelayedStore extends InMemoryTaskStore {
      inserts = 0;
      override async insert(handle: TaskHandle) {
        // Let the first run finish before a second insert could overwrite it.
        if (++this.inserts === 2) await setImmediate();
        await super.insert(handle);
      }
    }
    const store = new DelayedStore();
    Task.configure({ customStore: store });
    let runs = 0;
    const submit = () => Task.submit("custom", () => ++runs, { id: "dup" });

    const [first, second] = await Promise.all([submit(), submit()]);
    const finished = await waitForState("dup", "finished");

    expect(runs).toBe(1);
    expect(store.inserts).toBe(1);
    expect(second).toBe(first);
    expect(finished.result).toBe(1);
    expect(await submit()).toEqual(finished);
  });

  it("reserves only this id before a custom store can reenter submit", async () => {
    const store = new InMemoryTaskStore();
    Task.configure({ customStore: store });
    let duplicate: Promise<TaskHandle> | undefined;
    vi.spyOn(store, "get").mockImplementationOnce(async (id) => {
      duplicate = Task.submit("custom", () => "duplicate", { id });
      await Task.submit("custom", () => "independent", { id: "other" });
      return undefined;
    });

    const first = await Task.submit("custom", () => "first", { id: "reentrant" });
    const finished = await waitForState(first.id, "finished");

    expect(await duplicate).toBe(first);
    expect(finished.result).toBe("first");
    expect((await waitForState("other", "finished")).result).toBe("independent");
  });

  it.each(["get", "insert"] as const)("allows retry after a shared %s failure", async (method) => {
    const store = new InMemoryTaskStore();
    Task.configure({ customStore: store });
    const failure = new Error("store unavailable");
    vi.spyOn(store, method).mockRejectedValueOnce(failure);
    const submit = () => Task.submit("custom", () => "done", { id: "retry" });

    const attempts = await Promise.allSettled([submit(), submit()]);
    const retry = await submit();
    const finished = await waitForState(retry.id, "finished");

    expect(attempts).toEqual([
      { status: "rejected", reason: failure },
      { status: "rejected", reason: failure },
    ]);
    expect(finished.result).toBe("done");
  });

  it("keeps every task lifecycle write in the store the caller passed", async () => {
    const store = new ObservedTaskStore();
    Task.configure({ customStore: store });

    const submitted = await Task.submit("custom", async () => "done");
    const finished = await waitForState(submitted.id, "finished");

    expect(finished.result).toBe("done");
    expect(store.written.filter((h) => h.id === submitted.id).map((h) => h.state)).toEqual(
      expect.arrayContaining(["queued", "running", "finished"]),
    );
    expect(await store.get(submitted.id)).toEqual(finished);
  });

  it("refuses both store and customStore with ConfigurationError", () => {
    expect(() =>
      Task.configure({ store: { backend: "memory" }, customStore: new ObservedTaskStore() }),
    ).toThrow("Task.configure takes store or customStore, not both");
  });
});
