/**
 * Keeps the registry subscribed to its store's cancellation requests while it owns a task, so a
 * `cancel()` from another process reaches a task that never calls `ctx.emit`. A store without
 * `subscribeCancelRequests` leaves the registry with its checks at start and on each emit.
 *
 * Internal module, not part of the public API.
 */

import type { TaskStore } from "../../types/task.js";
import { diag } from "../diagnostics.js";

export interface CancelRequestWatch {
  /** Subscribes when the registry owns a task and is not subscribed, unsubscribes when it owns none. */
  sync(): void;
  /** Ends the subscription for good, as when the registry is reconfigured. */
  dispose(): void;
}

export function createCancelRequestWatch(
  store: TaskStore,
  owned: Map<string, AbortController>,
): CancelRequestWatch {
  let unsubscribe: (() => void) | undefined;
  let disposed = false;

  // The same abort a local cancel performs: the run loop writes the `cancelled` transition and
  // emits the one `cancelled` event once the work settles. A repeated request aborts nothing new.
  const onRequest = (taskId: string): void => {
    owned.get(taskId)?.abort("cancelRequested");
  };
  const onError = (error: Error): void => {
    diag(`[task] cancel request watch failed: ${error.message}\n`);
  };

  function stop(): void {
    const end = unsubscribe;
    unsubscribe = undefined;
    end?.();
  }

  function start(subscribe: NonNullable<TaskStore["subscribeCancelRequests"]>): void {
    try {
      unsubscribe = subscribe.call(store, onRequest, onError);
    } catch (err) {
      // The task still runs; it hears of a request at start and on each emit, as before.
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  }

  return {
    sync() {
      const subscribe = store.subscribeCancelRequests;
      if (disposed || subscribe === undefined) return;
      if (owned.size === 0) stop();
      else if (unsubscribe === undefined) start(subscribe);
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
