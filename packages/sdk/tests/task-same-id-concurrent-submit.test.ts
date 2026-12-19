/**
 * Submissions that share an id are single-flight even when they race: the second call must not
 * read the store before the first one inserted its handle, so work runs once and both callers
 * get the same queued handle.
 */

import { setImmediate } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __resetTaskRegistryForTests } from "../src/internal/task/registry.js";
import { InMemoryTaskStore } from "../src/internal/task/store.js";
import { Task } from "../src/task.js";
import type { TaskHandle, TaskInsertResult } from "../src/types/task.js";
import { pollUntil } from "./helpers/poll-until.js";

/** A store whose second insert yields once, the way a slower backend would. */
class SlowSecondInsertStore extends InMemoryTaskStore {
  attempts = 0;
  inserts = 0;

  override async insertIfAbsent(handle: TaskHandle): Promise<TaskInsertResult> {
    this.attempts += 1;
    if (this.attempts === 2) await setImmediate();
    const result = await super.insertIfAbsent(handle);
    if (result.inserted) this.inserts += 1;
    return result;
  }
}

describe("Task.submit with one id from concurrent callers", () => {
  beforeEach(() => __resetTaskRegistryForTests());
  afterEach(() => __resetTaskRegistryForTests());

  it("runs the work once and returns the same handle to both callers", async () => {
    const store = new SlowSecondInsertStore();
    Task.configure({ customStore: store, maxConcurrent: 4 });
    let runs = 0;
    const submitOnce = () =>
      Task.submit(
        "custom",
        async () => {
          runs += 1;
          return runs;
        },
        { id: "dup" },
      );

    const [first, second] = await Promise.all([submitOnce(), submitOnce()]);

    // The second caller gets the stored handle of the same task, which may have started by then.
    expect({ id: second.id, submittedAt: second.submittedAt }).toEqual({
      id: first.id,
      submittedAt: first.submittedAt,
    });
    expect(store.inserts).toBe(1);
    await pollUntil(async () => (await Task.get("dup"))?.state === "finished", {
      message: async () => `task dup was "${(await Task.get("dup"))?.state}", expected finished`,
    });
    expect(runs).toBe(1);
  });

  it("reserves the id before a custom store can submit it again during lookup", async () => {
    const store = new InMemoryTaskStore();
    const calls: string[] = [];
    let reentered = false;
    let duplicate: Promise<TaskHandle> | undefined;
    Task.configure({
      // A custom store without insertIfAbsent uses the get-then-insert path.
      customStore: {
        insert: store.insert.bind(store),
        update: store.update.bind(store),
        list: store.list.bind(store),
        delete: store.delete.bind(store),
        evictTerminalOlderThan: store.evictTerminalOlderThan.bind(store),
        async get(id) {
          const snapshot = store.get(id);
          if (id === "dup" && !reentered) {
            reentered = true;
            duplicate = Task.submit("custom", () => calls.push("duplicate"), { id });
            await setImmediate();
          }
          return snapshot;
        },
      },
    });

    const first = await Task.submit("custom", () => calls.push("first"), { id: "dup" });
    const second = await duplicate;
    await pollUntil(async () => (await Task.get("dup"))?.state === "finished", {
      message: async () => `task dup was "${(await Task.get("dup"))?.state}", expected finished`,
    });

    expect(calls).toEqual(["first"]);
    expect(second).toMatchObject({ id: first.id, submittedAt: first.submittedAt });
  });
});
