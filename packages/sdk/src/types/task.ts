/**
 * Owner: `internal/task/` (4 of 5 importers). Derived from the import graph, not declared —
 * `tests/lint/types-name-their-owner.test.ts` re-derives it.
 *
 * Public type contract for the Task observability registry (ADRs D361-D374).
 *
 * Tasks are an opt-in observability layer over async work in the SDK
 * (`Agent.send`, `Agent.batch`, `Workflow.run`, `Cron` fires). They have
 * a closed 5-state lifecycle (D362), discriminated events (D366), and a
 * pluggable store (D364). The `Task` facade in `task.ts` is the public
 * surface; consumers import these types from `loopzero-sdk`.
 *
 * @public
 */

/**
 * Closed enum of the 5 lifecycle states (D362).
 *
 * Transitions are acyclic:
 *   queued → running → (finished | error | cancelled)
 *   queued → cancelled (direct, no run started)
 */
export type TaskState = "queued" | "running" | "finished" | "error" | "cancelled";

/** Discriminator of the runtime that produced a task (D374). */
export type TaskKind = "run" | "batch" | "workflow" | "cron" | "custom";

/** Discriminated union of task lifecycle events (D366). */
export type TaskEvent =
  | {
      readonly type: "submitted";
      readonly taskId: string;
      readonly kind: TaskKind;
      readonly submittedAt: number;
      readonly meta?: Record<string, unknown>;
      /** D372 — flag set on the first yielded event when the ring buffer was at cap. */
      readonly truncated?: boolean;
    }
  | { readonly type: "started"; readonly taskId: string; readonly startedAt: number }
  | {
      readonly type: "progress";
      readonly taskId: string;
      readonly at: number;
      readonly payload: unknown;
    }
  | {
      readonly type: "finished";
      readonly taskId: string;
      readonly finishedAt: number;
      readonly result: unknown;
    }
  | {
      readonly type: "errored";
      readonly taskId: string;
      readonly erroredAt: number;
      readonly error: { readonly code: string; readonly message: string };
    }
  | {
      readonly type: "cancelled";
      readonly taskId: string;
      readonly cancelledAt: number;
      readonly reason?: string;
    };

/** Public read-only view of a task entry in the registry. */
export interface TaskHandle {
  readonly id: string;
  readonly kind: TaskKind;
  readonly state: TaskState;
  readonly submittedAt: number;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly cancelledAt?: number;
  readonly erroredAt?: number;
  readonly result?: unknown;
  readonly error?: { readonly code: string; readonly message: string };
  readonly meta?: Record<string, unknown>;
  /**
   * EC-7 — cross-process best-effort cancel flag. Set by CLI
   * `loopzero-sdk tasks cancel` via JsonFileTaskStore. The owning process
   * polls at checkpoints and honors via AbortController. Always
   * `undefined` for in-process cancel paths (which go directly through
   * AbortController).
   */
  readonly cancelRequested?: boolean;
  /**
   * Why the task was cancelled, when whoever cancelled it said. Free text, written alongside
   * `cancelledAt` for a `queued` task and alongside `cancelRequested` for a `running` one.
   *
   * Absent when no reason was given — an empty string is not a reason, and a default like
   * "cancelled" would put words in the operator's mouth. `loopzero-sdk tasks cancel --reason` is what
   * writes it (#351); nothing in the runtime reads it, because it exists for the human reading the
   * registry later.
   */
  readonly cancelReason?: string;
}

/** Query filter for `Task.list`. */
export interface TaskFilter {
  readonly state?: TaskState | readonly TaskState[];
  readonly kind?: TaskKind | readonly TaskKind[];
  readonly submittedAfter?: number;
  readonly submittedBefore?: number;
  /**
   * Defaults to 100. `JsonFileTaskStore` returns the newest matching tasks first and reads its
   * whole directory to find them (256 files at a time); page past this limit with
   * `submittedBefore` (#362).
   */
  readonly limit?: number;
}

/** Options for `Task.submit`. */
export interface TaskSubmitOptions {
  /**
   * Optional user-supplied ID. Must match grammar `^[a-z0-9][a-z0-9_-]*$`
   * and MUST NOT start with the reserved prefixes `wf-` / `b-` / `cron-`
   * (D368, EC-5). When omitted, `crypto.randomUUID()` is used.
   */
  readonly id?: string;
  readonly meta?: Record<string, unknown>;
  /**
   * Optional caller-provided AbortSignal. If already aborted at submit
   * time, the registry short-circuits to `cancelled` without acquiring
   * a semaphore slot (EC-4).
   */
  readonly signal?: AbortSignal;
  /**
   * SE2 — an opt-in {@link import("./run-events.js").RunEventSink}. The task's
   * lifecycle is forwarded to it as typed `task_started` / `task_updated` /
   * `task_completed` RunEvents, so a caller that spawned the task can observe it
   * through the same `onRunEvent` channel as the rest of the run. Best-effort (a
   * throwing sink never breaks the task). The dedicated `Task.subscribe(id)`
   * channel is unaffected.
   */
  readonly onRunEvent?: import("./run-events.js").RunEventSink;
}

/**
 * Storage interface used by the task registry. `InMemoryTaskStore` and `JsonFileTaskStore` ship with
 * the SDK; another implementation (for example `PostgresTaskStore` from `loopzero-storage-postgres`)
 * is passed as `Task.configure({ customStore })`.
 *
 * Every id-taking method rejects an id outside the task-id grammar with `InvalidTaskIdError`, and
 * reports a missing id as `undefined` (`get`, `update`) or `false` (`delete`), never by throwing.
 *
 * @public
 */
export interface TaskStore {
  /** Store `handle`, replacing any handle with the same id. */
  insert(handle: TaskHandle): Promise<void>;
  /**
   * Optional. Store `handle` only when no handle with its id exists, as one atomic step, and return
   * the handle the store holds afterwards: `inserted: true` with `handle` itself, or
   * `inserted: false` with the handle that was already there.
   *
   * `Task.submit` uses it so that two processes submitting one id run the work once. A store
   * without this method keeps the older behavior: submits of one id are admitted once per process,
   * and two processes sharing the store can both run it.
   */
  insertIfAbsent?(handle: TaskHandle): Promise<TaskInsertResult>;
  /** Replace the handle of `id` with `mutate(current)`; `undefined` when there is none. */
  update(id: string, mutate: (h: TaskHandle) => TaskHandle): Promise<TaskHandle | undefined>;
  /** The handle of `id`, or `undefined`. */
  get(id: string): Promise<TaskHandle | undefined>;
  /**
   * Returns at most `filter.limit ?? 100` matching handles.
   *
   * `JsonFileTaskStore` returns them newest-first and considers every task in its
   * directory, reading at most 256 files concurrently (#362 — that number bounds
   * I/O, not which tasks are visible). Walk past `limit` by passing the oldest
   * `submittedAt` of a page as the next call's `submittedBefore`; the ordering is
   * what makes that a cursor rather than a re-roll of an arbitrary subset.
   * `InMemoryTaskStore` applies the same filters but does not order its result.
   */
  list(filter: TaskFilter): Promise<TaskHandle[]>;
  /** Remove the handle of `id`; `false` when there was none. */
  delete(id: string): Promise<boolean>;
  /** Removes terminal handles whose terminal-timestamp is older than `epochMs`. */
  evictTerminalOlderThan(epochMs: number): Promise<number>;
  /**
   * Optional. Tells the caller when `cancelRequested` becomes true for a running task, whichever
   * process or store instance wrote it, so the process that owns the task can stop it without
   * waiting for the task to report progress.
   *
   * The registry calls it while it owns at least one task and calls the returned function when it
   * owns none. `listener` receives the task id. It may fire more than once for one request (a
   * store that reconnects reports the requests still pending), so listeners must be idempotent.
   * `onError` receives every failure of the subscription itself (a watcher that died, a lost
   * connection) and must not throw; a store reports there instead of dropping the failure.
   *
   * A store without this method keeps the older behavior: the owner sees the request only when the
   * task starts and each time it calls `ctx.emit`.
   */
  subscribeCancelRequests?(
    listener: (taskId: string) => void,
    onError: (error: Error) => void,
  ): () => void;
}

/**
 * What {@link TaskStore.insertIfAbsent} returns: whether this call stored the handle, and the handle
 * the store holds for that id now.
 *
 * @public
 */
export interface TaskInsertResult {
  readonly inserted: boolean;
  readonly handle: TaskHandle;
}

/** Options shape for `TaskStore` factory (D364). */
export type TaskStoreOptions =
  | { readonly backend: "memory" }
  | { readonly backend: "json"; readonly dir: string };

/** Result of `Task.cancel` (D365 — idempotent). */
export interface TaskCancelResult {
  /** True when this call stopped the task: it was queued or running in this process. */
  readonly cancelled: boolean;
  readonly alreadyTerminal: boolean;
  /**
   * True when the task runs in another process sharing the store, so this call only recorded
   * `cancelRequested` for its owner; `cancelled` is false then. The task becomes `cancelled` once
   * its owner stops it.
   */
  readonly requested?: boolean;
}
