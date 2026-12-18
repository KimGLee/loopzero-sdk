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
import type { TaskHandle } from "../src/types/task.js";
import { pollUntil } from "./helpers/poll-until.js";

/** A store whose second insert yields once, the way a slower backend would. */
class SlowSecondInsertStore extends InMemoryTaskStore {
  inserts = 0;

  override async insert(handle: TaskHandle): Promise<void> {
    this.inserts += 1;
    if (this.inserts === 2) await setImmediate();
    return super.insert(handle);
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

    expect(second).toEqual(first);
    expect(store.inserts).toBe(1);
    await pollUntil(async () => (await Task.get("dup"))?.state === "finished", {
      message: async () => `task dup was "${(await Task.get("dup"))?.state}", expected finished`,
    });
    expect(runs).toBe(1);
  });

  it("reserves the id before a custom store can submit it again during lookup", async () => {
    const calls: string[] = [];
    let duplicate: Promise<TaskHandle> | undefined;
    class ReentrantStore extends InMemoryTaskStore {
      private reentered = false;

      override async get(id: string) {
        const snapshot = super.get(id);
        if (id === "dup" && !this.reentered) {
          this.reentered = true;
          duplicate = Task.submit("custom", () => calls.push("duplicate"), { id });
          // Let any duplicate work finish before returning the original empty snapshot.
          await setImmediate();
        }
        return snapshot;
      }
    }
    Task.configure({ customStore: new ReentrantStore() });

    const first = await Task.submit("custom", () => calls.push("first"), { id: "dup" });
    const second = await duplicate;
    await pollUntil(async () => (await Task.get("dup"))?.state === "finished", {
      message: "task dup did not finish",
    });

    expect(calls).toEqual(["first"]);
    expect(second).toEqual(first);
  });
});
