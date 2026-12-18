import type { TaskHandle } from "../../types/task.js";

interface Registration {
  readonly handle: TaskHandle;
  /** Only the caller that queued new work gets its controller and can start it. */
  readonly aborter?: AbortController;
}

/** D367 — share registration within this registry, never the wait for a slot or the work. */
export class TaskRegistrations {
  private readonly pending = new Map<string, Promise<Registration>>();

  async register(id: string, create: () => Promise<Registration>): Promise<Registration> {
    const current = this.pending.get(id);
    if (current !== undefined) return { handle: (await current).handle };

    // Publish the promise before even get() can synchronously reenter submit().
    const registration = Promise.resolve().then(create);
    this.pending.set(id, registration);
    try {
      return await registration;
    } finally {
      // On failure a retry gets a fresh lookup. On success the store owns the handle.
      this.pending.delete(id);
    }
  }
}
