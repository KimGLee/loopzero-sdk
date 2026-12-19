/**
 * D367 single-flight for `submit(id)`: the first call for an id inserts its queued handle, and
 * every later call gets the stored handle back without running any work. Calls for one id are
 * chained, so a later caller reads the store only after the earlier insert landed; without the
 * chain two concurrent calls both read "absent", both insert, and the work runs twice.
 *
 * The chain lives in one process. Across processes sharing a store, a store with
 * `insertIfAbsent` decides: its insert refuses an id that exists, so one submit wins. A store
 * without it is read, then written, and two processes can still both run the work.
 *
 * Internal module, not part of the public API.
 */

import type { TaskHandle, TaskStore } from "../../types/task.js";

export interface Admission {
  readonly handle: TaskHandle;
  /** False when the id was already in the store, so this submit must not run any work. */
  readonly created: boolean;
}

/** The admission in flight for each id. */
export type AdmissionsInFlight = Map<string, Promise<Admission>>;

export async function admitSubmission(
  store: TaskStore,
  admissions: AdmissionsInFlight,
  id: string,
  queuedHandle: () => TaskHandle,
): Promise<Admission> {
  const earlier = admissions.get(id);
  // Publish the admission before a custom store can synchronously submit the same id.
  const admission = Promise.resolve().then(async (): Promise<Admission> => {
    // The earlier caller receives its own failure; this one only waits for it to settle.
    if (earlier !== undefined) await Promise.allSettled([earlier]);
    if (store.insertIfAbsent !== undefined) {
      const { inserted, handle } = await store.insertIfAbsent(queuedHandle());
      return { handle, created: inserted };
    }
    const existing = await store.get(id);
    if (existing !== undefined) return { handle: existing, created: false };
    const handle = queuedHandle();
    await store.insert(handle);
    return { handle, created: true };
  });
  admissions.set(id, admission);
  try {
    return await admission;
  } finally {
    if (admissions.get(id) === admission) admissions.delete(id);
  }
}
