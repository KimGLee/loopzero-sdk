/**
 * The `LISTEN` side of `PostgresTaskStore.subscribeCancelRequests`. `update` sends a
 * `pg_notify` on {@link TASK_CANCEL_CHANNEL} in the transaction that sets `cancelRequested`, so the
 * notification exists only once the flag is committed. Each subscription holds one pooled
 * connection that listens on the channel, and gives it back when it ends.
 *
 * A connection that fails is destroyed, reported, and replaced after a backoff. Notifications sent
 * while no connection listened are lost, so every new connection first reports the requests still
 * pending in the table; that is why a listener may hear of one request more than once.
 */

import type { PostgresPoolClient } from "./pool.js";

/** One channel for every schema; the payload names the schema, so channel names stay short. */
export const TASK_CANCEL_CHANNEL = "loopzero_task_cancel_requested";

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

/** The payload `update` sends, as JSON. */
export interface TaskCancelNotice {
  readonly schema: string;
  readonly taskId: string;
}

interface Notification {
  readonly channel: string;
  readonly payload?: string;
}

/** A pooled `pg` client: it emits `notification` and `error` and lets both be removed. */
interface ListeningClient extends PostgresPoolClient {
  on(event: "notification", listener: (msg: Notification) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  off(event: "notification", listener: (msg: Notification) => void): unknown;
  off(event: "error", listener: (err: Error) => void): unknown;
}

function canListen(client: PostgresPoolClient): client is ListeningClient {
  return typeof client.on === "function" && typeof client.off === "function";
}

export interface CancelListenerDeps {
  readonly schemaName: string;
  /** A connection from the store's pool, after its migrations ran. */
  connect(): Promise<PostgresPoolClient>;
  /** Ids of running tasks whose `cancelRequested` is already set, read on `client`. */
  pending(client: PostgresPoolClient): Promise<string[]>;
  /** The failure as the store reports it, a `PostgresStorageError`. */
  wrap(err: unknown): Error;
}

export interface CancelListener {
  /** Stops listening and gives the connection back. Resolves once it is back in the pool. */
  close(): Promise<void>;
}

interface Held {
  readonly client: ListeningClient;
  detach(): void;
}

export function listenForCancelRequests(
  deps: CancelListenerDeps,
  listener: (taskId: string) => void,
  onError: (error: Error) => void,
): CancelListener {
  let closed = false;
  let held: Held | undefined;
  let opening: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let retryMs = FIRST_RETRY_MS;

  const report = (err: unknown): void => {
    if (!closed) onError(deps.wrap(err));
  };
  const deliver = (taskId: string): void => {
    if (closed) return;
    try {
      listener(taskId);
    } catch (err) {
      report(err);
    }
  };

  function scheduleRetry(): void {
    if (closed) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      start();
    }, retryMs);
    retryTimer.unref();
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  }

  /** The held connection failed: destroy it, report why, and open another later. */
  function lose(err: unknown): void {
    const lost = held;
    if (lost === undefined) return;
    held = undefined;
    lost.client.release(err instanceof Error ? err : true);
    lost.detach();
    report(err);
    scheduleRetry();
  }

  function hold(client: ListeningClient): void {
    const onNotification = (msg: Notification): void => {
      if (msg.channel !== TASK_CANCEL_CHANNEL || msg.payload === undefined) return;
      let notice: TaskCancelNotice;
      try {
        notice = JSON.parse(msg.payload) as TaskCancelNotice;
      } catch (err) {
        report(err);
        return;
      }
      if (notice.schema === deps.schemaName) deliver(notice.taskId);
    };
    const onClientError = (err: Error): void => lose(err);
    client.on("notification", onNotification);
    client.on("error", onClientError);
    held = {
      client,
      detach: () => {
        client.off("notification", onNotification);
        client.off("error", onClientError);
      },
    };
  }

  async function open(): Promise<void> {
    let client: PostgresPoolClient;
    try {
      client = await deps.connect();
    } catch (err) {
      report(err);
      scheduleRetry();
      return;
    }
    if (closed) {
      client.release();
      return;
    }
    if (!canListen(client)) {
      client.release();
      // A pool whose clients cannot report notifications never will: no retry.
      report(new Error("the pool's clients do not emit LISTEN notifications"));
      return;
    }
    hold(client);
    try {
      await client.query(`LISTEN ${TASK_CANCEL_CHANNEL}`);
      const pending = await deps.pending(client);
      retryMs = FIRST_RETRY_MS;
      for (const taskId of pending) deliver(taskId);
    } catch (err) {
      lose(err);
    }
  }

  function start(): void {
    opening = open().finally(() => {
      opening = undefined;
    });
  }

  /** Give the connection back clean, or destroy it when `UNLISTEN` fails. */
  async function giveBack(): Promise<void> {
    const ending = held;
    held = undefined;
    if (ending === undefined) return;
    try {
      await ending.client.query(`UNLISTEN ${TASK_CANCEL_CHANNEL}`);
      ending.client.release();
    } catch (err) {
      ending.client.release(err instanceof Error ? err : true);
      onError(deps.wrap(err));
    } finally {
      ending.detach();
    }
  }

  start();
  return {
    close() {
      if (closing !== undefined) return closing;
      closed = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      closing = (async () => {
        await opening;
        await giveBack();
      })();
      return closing;
    },
  };
}
