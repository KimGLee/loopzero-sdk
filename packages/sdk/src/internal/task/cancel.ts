/**
 * `cancel(id)`: stops a queued or running task, or asks the process that owns a running task to
 * stop it. Split out of the registry, like `subscribe`, which reaches its state through
 * {@link CancelDeps}.
 *
 * Internal module, not part of the public API.
 */

import type { TaskCancelResult, TaskEvent, TaskHandle, TaskState } from "../../types/task.js";
import { isValidTaskId } from "./task-id.js";
import { startTaskCancelSpan } from "./telemetry.js";

export interface CancelDeps {
  get(id: string): Promise<TaskHandle | undefined>;
  /** The controllers of the tasks this process runs or has queued. */
  aborters(): Map<string, AbortController>;
  /** Writes the new state; `undefined` when the store did not take the write. */
  transition(
    id: string,
    next: TaskState,
    patch: Partial<TaskHandle>,
  ): Promise<TaskHandle | undefined>;
  /** Store update that reports a failure as `undefined` instead of throwing. */
  update(id: string, mutate: (h: TaskHandle) => TaskHandle): Promise<TaskHandle | undefined>;
  emit(id: string, event: TaskEvent): void;
}

const NOT_FOUND: TaskCancelResult = { cancelled: false, alreadyTerminal: false };
/** The store rejected the write that would have stopped a task another process owns. */
const NOT_STOPPED: TaskCancelResult = { cancelled: false, alreadyTerminal: false };
const CANCELLED: TaskCancelResult = { cancelled: true, alreadyTerminal: false };
/** The owner has the request; the task is not stopped yet, so this is not reported as cancelled. */
const REQUESTED: TaskCancelResult = { cancelled: false, alreadyTerminal: false, requested: true };

export function buildCancel(deps: CancelDeps) {
  async function cancelQueued(id: string, reason?: string): Promise<TaskCancelResult> {
    // Taken over before the first await, so the submit waiting for a slot sees that its
    // controller is gone (`cancelTookOver` in the registry) and never starts the work.
    const aborter = deps.aborters().get(id);
    deps.aborters().delete(id);
    aborter?.abort(reason ?? "cancelled");
    const cancelledAt = Date.now();
    const withReason = reason !== undefined ? { cancelReason: reason } : {};
    const written = await deps.transition(id, "cancelled", { cancelledAt, ...withReason });
    // With no controller here, the task waits in another process sharing the store, and only the
    // stored `cancelled` state keeps it from starting. A write the store rejected stopped nothing.
    if (written === undefined && aborter === undefined) return NOT_STOPPED;
    deps.emit(id, {
      type: "cancelled",
      taskId: id,
      cancelledAt,
      ...(reason !== undefined ? { reason } : {}),
    });
    return CANCELLED;
  }

  /**
   * A running task with no controller here belongs to another process sharing the store. Write
   * the same `cancelRequested` flag `loopzero-sdk tasks cancel` writes. The owner aborts the task
   * as soon as its store reports the request (`subscribeCancelRequests`), or at its next start or
   * emit check on a store without it (EC-7). Reported as `requested`, never `cancelled`: nothing
   * has stopped yet. All false when the store could not take the request.
   */
  async function requestCancelFromOwner(id: string, reason?: string): Promise<TaskCancelResult> {
    const withReason = reason !== undefined ? { cancelReason: reason } : {};
    const updated = await deps.update(id, (h) =>
      h.state === "running" ? { ...h, cancelRequested: true, ...withReason } : h,
    );
    if (updated === undefined) return NOT_FOUND;
    if (updated.state === "running") return REQUESTED;
    return { cancelled: false, alreadyTerminal: updated.state !== "queued" };
  }

  async function cancelLive(
    id: string,
    currentState: TaskState,
    reason?: string,
  ): Promise<TaskCancelResult> {
    if (currentState === "queued") return cancelQueued(id, reason);
    // running: trigger the AbortController; the registry's run loop writes the transition.
    const aborter = deps.aborters().get(id);
    if (aborter === undefined) return requestCancelFromOwner(id, reason);
    aborter.abort(reason ?? "cancelled");
    return CANCELLED;
  }

  return async function cancel(id: string, reason?: string): Promise<TaskCancelResult> {
    if (!isValidTaskId(id, true)) return NOT_FOUND;
    const handle = await deps.get(id);
    if (handle === undefined) return NOT_FOUND;
    if (handle.state === "finished" || handle.state === "error" || handle.state === "cancelled") {
      return { cancelled: false, alreadyTerminal: true };
    }
    const span = startTaskCancelSpan({
      taskId: id,
      ...(reason !== undefined ? { reason } : {}),
      via: "api",
    });
    try {
      return await cancelLive(id, handle.state, reason);
    } finally {
      span.end();
    }
  };
}
