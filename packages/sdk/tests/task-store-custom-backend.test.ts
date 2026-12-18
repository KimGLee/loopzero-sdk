/**
 * `Task.configure({ customStore })` (OC-131): the registry keeps its tasks in
 * a store the caller built, so a store shared by several processes (PostgreSQL) can back it.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
