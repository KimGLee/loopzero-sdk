/**
 * Two registries sharing one store, each a fresh copy of the registry module the way two processes
 * each load their own, submit the same task id at the same time. The store admits one of them: the
 * work runs once and both callers get the handle of that one task.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { TaskStoreUnreadableError } from "../../../src/errors.js";
import { InMemoryTaskStore, JsonFileTaskStore } from "../../../src/internal/task/store.js";
import type { TaskStore, TaskStoreOptions } from "../../../src/types/task.js";
import { pollUntil } from "../../helpers/poll-until.js";

type Registry = typeof import("../../../src/internal/task/registry.js");

const registries: Registry[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const registry of registries.splice(0)) registry.__resetTaskRegistryForTests();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function freshRegistry(
  options: { customStore: TaskStore } | { store: TaskStoreOptions },
): Promise<Registry> {
  vi.resetModules();
  const registry = await import("../../../src/internal/task/registry.js");
  registry.configure(options);
  registries.push(registry);
  return registry;
}

async function expectOneRun(first: Registry, second: Registry): Promise<void> {
  let runs = 0;
  const work = async (): Promise<string> => {
    runs += 1;
    return "done";
  };

  const [a, b] = await Promise.all([
    first.submit({ kind: "custom", id: "render-42", work, meta: { via: "first" } }),
    second.submit({ kind: "custom", id: "render-42", work, meta: { via: "second" } }),
  ]);

  // Both callers hold the handle of the one task the store admitted.
  expect(b).toEqual(a);
  await pollUntil(async () => (await first.get("render-42"))?.state === "finished", {
    message: async () => `task is ${(await first.get("render-42"))?.state}`,
  });
  expect(runs).toBe(1);
}

describe("same task id submitted through two registries sharing a store", () => {
  it("runs the work once over a shared in-memory store", async () => {
    const store = new InMemoryTaskStore();
    await expectOneRun(
      await freshRegistry({ customStore: store }),
      await freshRegistry({ customStore: store }),
    );
  });

  it("runs the work once over a shared JSON directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "task-admission-"));
    dirs.push(dir);
    await expectOneRun(
      await freshRegistry({ store: { backend: "json", dir } }),
      await freshRegistry({ store: { backend: "json", dir } }),
    );
  });
});

describe("JsonFileTaskStore.insertIfAbsent", () => {
  it("refuses an id whose file exists but cannot be read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "task-admission-"));
    dirs.push(dir);
    writeFileSync(join(dir, "broken.json"), "{ not json");
    const store = new JsonFileTaskStore(dir);

    const attempt = store.insertIfAbsent({
      id: "broken",
      kind: "custom",
      state: "queued",
      submittedAt: 1,
    });

    await expect(attempt).rejects.toBeInstanceOf(TaskStoreUnreadableError);
    await expect(attempt).rejects.toMatchObject({
      taskId: "broken",
      code: "task_store_unreadable",
    });
    expect(readFileSync(join(dir, "broken.json"), "utf8")).toBe("{ not json");
  });

  it("returns the handle already stored without replacing it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "task-admission-"));
    dirs.push(dir);
    const store = new JsonFileTaskStore(dir);
    const stored = { id: "t1", kind: "custom", state: "queued", submittedAt: 1 } as const;
    await store.insert(stored);

    const result = await store.insertIfAbsent({ ...stored, submittedAt: 2 });

    expect(result).toEqual({ inserted: false, handle: stored });
    expect(readdirSync(dir).filter((name) => name.includes(".tmp"))).toEqual([]);
  });
});
