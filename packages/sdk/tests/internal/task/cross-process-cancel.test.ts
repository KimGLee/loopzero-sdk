/**
 * A task that never calls `ctx.emit` stops when another registry sharing its store cancels it.
 * Each registry is a fresh copy of the registry module, the way two processes each load their
 * own; they share only the store, an `InMemoryTaskStore` instance or a JSON directory.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryTaskStore } from "../../../src/internal/task/store.js";
import type { TaskEvent, TaskStoreOptions } from "../../../src/types/task.js";
import { pollUntil } from "../../helpers/poll-until.js";

type Registry = typeof import("../../../src/internal/task/registry.js");

const registries: Registry[] = [];
const dirs: string[] = [];

afterEach(() => {
  for (const registry of registries.splice(0)) registry.__resetTaskRegistryForTests();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function freshRegistry(
  options: { customStore: InMemoryTaskStore; maxConcurrent?: number } | { store: TaskStoreOptions },
): Promise<Registry> {
  vi.resetModules();
  const registry = await import("../../../src/internal/task/registry.js");
  registry.configure(options);
  registries.push(registry);
  return registry;
}

/** Work that never reports progress and ends only when its signal aborts. */
function quietWork({ signal }: { signal: AbortSignal }): Promise<string> {
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve("stopped"), { once: true });
  });
}

async function expectRemoteCancelStopsQuietTask(owner: Registry, other: Registry): Promise<void> {
  await owner.submit({ kind: "custom", id: "quiet", work: quietWork });
  await pollUntil(async () => (await owner.get("quiet"))?.state === "running", {
    message: "the task never started",
  });
  const events: TaskEvent["type"][] = [];
  const reading = (async () => {
    for await (const event of owner.subscribe("quiet")) events.push(event.type);
  })();

  await other.cancel("quiet");

  await pollUntil(async () => (await owner.get("quiet"))?.state === "cancelled", {
    message: async () => `still ${(await owner.get("quiet"))?.state} after the remote cancel`,
  });
  await reading;
  expect(events).toEqual(["submitted", "started", "cancelled"]);
}

describe("a remote cancel stops a task that never emits progress", () => {
  it("with one in-memory store shared by both registries", async () => {
    const shared = new InMemoryTaskStore();
    const owner = await freshRegistry({ customStore: shared });
    const other = await freshRegistry({ customStore: shared });

    await expectRemoteCancelStopsQuietTask(owner, other);
  });

  it("with JSON file stores over one directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "task-remote-cancel-"));
    dirs.push(dir);
    const owner = await freshRegistry({ store: { backend: "json", dir } });
    const other = await freshRegistry({ store: { backend: "json", dir } });

    await expectRemoteCancelStopsQuietTask(owner, other);
  });
});

/** Rejects every write that would move `failingId` to `cancelled`. */
class CancelWriteFailsStore extends InMemoryTaskStore {
  constructor(private readonly failingId: string) {
    super();
  }

  override update(
    id: string,
    mutate: Parameters<InMemoryTaskStore["update"]>[1],
  ): ReturnType<InMemoryTaskStore["update"]> {
    return super.update(id, (handle) => {
      const next = mutate(handle);
      if (id === this.failingId && next.state === "cancelled") throw new Error("write failed");
      return next;
    });
  }
}

/** Queues `id` on `owner` behind a task that holds its only slot until the returned release runs. */
async function queueBehindBlocker(
  owner: Registry,
  id: string,
  work: () => void,
): Promise<{ release: () => void; submitted: Promise<unknown> }> {
  let release: () => void = () => {};
  const blocker = new Promise<void>((resolve) => {
    release = resolve;
  });
  await owner.submit({ kind: "custom", id: "blocker", work: () => blocker });
  const submitted = owner.submit({ kind: "custom", id, work });
  await pollUntil(async () => (await owner.get(id))?.state === "queued", {
    message: `task ${id} was never queued`,
  });
  return { release, submitted };
}

describe("a remote cancel of a queued task", () => {
  it("reports cancelled and the task never runs when the store takes the write", async () => {
    const shared = new InMemoryTaskStore();
    const owner = await freshRegistry({ customStore: shared, maxConcurrent: 1 });
    const other = await freshRegistry({ customStore: shared });
    let ran = false;
    const { release, submitted } = await queueBehindBlocker(owner, "queued-task", () => {
      ran = true;
    });

    expect(await other.cancel("queued-task")).toEqual({ cancelled: true, alreadyTerminal: false });
    release();
    await submitted;
    for await (const _event of owner.subscribe("queued-task")) {
      // drain until the terminal event
    }

    expect(ran).toBe(false);
    expect((await owner.get("queued-task"))?.state).toBe("cancelled");
  });

  it("does not report cancelled when the store rejects the cancel write", async () => {
    const shared = new CancelWriteFailsStore("queued-task");
    const owner = await freshRegistry({ customStore: shared, maxConcurrent: 1 });
    const other = await freshRegistry({ customStore: shared });
    let ran = false;
    const { release, submitted } = await queueBehindBlocker(owner, "queued-task", () => {
      ran = true;
    });

    const result = await other.cancel("queued-task");

    expect(result).toEqual({ cancelled: false, alreadyTerminal: false });
    expect((await owner.get("queued-task"))?.state).toBe("queued");
    release();
    await submitted;
    await pollUntil(async () => (await owner.get("queued-task"))?.state === "finished", {
      message: async () => `task was "${(await owner.get("queued-task"))?.state}"`,
    });
    expect(ran).toBe(true);
  });
});
