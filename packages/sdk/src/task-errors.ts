/**
 * Errors raised by the Task API (`src/task.ts`).
 *
 * One actor, one module: these are about task identity and task lifecycle, and they change
 * when the Task surface changes rather than when the agent-run surface does. They extend
 * `LoopZeroAgentError` like every other error in this package — the hierarchy is the contract, and
 * `tests/lint/every-error-is-in-the-hierarchy.test.ts` enforces it wherever the class lives.
 *
 * Re-exported from `errors.ts`, so `loopzero-sdk/errors` still names every error in one place.
 *
 * NOTE ON THE MODULE TAG: this header deliberately carries no internal-visibility tag, and does not
 * even name one — TypeScript attaches a file-leading docblock to the FIRST declaration below it, and
 * `stripInternal: true` (tsconfig.base) then deletes that declaration from the emitted `.d.ts`.
 * `tsc --noEmit` stays clean and the declaration rollup fails with `"X" is not exported by "..."`.
 * Measured twice on this file on 2026-09-01: once with the tag, and again when the comment
 * EXPLAINING the trap quoted the tag verbatim and re-armed it.
 */

import { LoopZeroAgentError } from "./errors-base.js";

/**
 * Thrown when a user-supplied task ID violates the grammar
 * `^[a-z0-9][a-z0-9_-]*$` (D368) OR starts with a reserved adapter
 * prefix (`wf-` / `b-` / `cron-`, EC-5).
 *
 * @public
 */
export class InvalidTaskIdError extends LoopZeroAgentError {
  override readonly name: string = "InvalidTaskIdError";
  readonly taskId: string;

  constructor(message: string, taskId: string, options: { cause?: unknown } = {}) {
    super(message, {
      ...options,
      isRetryable: false,
      code: "invalid_task_id",
    });
    this.taskId = taskId;
  }
}

/**
 * Thrown when `Task.subscribe(id)` is called for a task that has been
 * evicted, never submitted, or evicted after retention (D373).
 *
 * @public
 */
export class TaskNotFoundError extends LoopZeroAgentError {
  override readonly name: string = "TaskNotFoundError";
  readonly taskId: string;

  constructor(taskId: string, options: { cause?: unknown } = {}) {
    super(`Task not found: ${taskId}`, {
      ...options,
      isRetryable: false,
      code: "task_not_found",
    });
    this.taskId = taskId;
  }
}

/**
 * Thrown when `CloudAgent` is asked to wrap a task (D370). Cloud
 * task observability is deferred until LoopScale PaaS GA.
 *
 * @public
 */
export class UnsupportedTaskOperationError extends LoopZeroAgentError {
  override readonly name: string = "UnsupportedTaskOperationError";
  readonly operation: string;

  constructor(operation: string, options: { cause?: unknown } = {}) {
    super(
      `Task operation "${operation}" is not supported on CloudAgent (pre-release; see ADR D370)`,
      {
        ...options,
        isRetryable: false,
        code: "task_op_unsupported",
      },
    );
    this.operation = operation;
  }
}

/**
 * A task store could not keep watching for cancellation requests: its watcher failed, or a task
 * file it was told about could not be read. Delivered to the `onError` callback of
 * `TaskStore.subscribeCancelRequests`, never thrown into a running task. Until the watch is back,
 * the owner of a task sees a request only when the task starts and each time it calls `ctx.emit`.
 *
 * @public
 */
export class TaskCancelWatchError extends LoopZeroAgentError {
  override readonly name: string = "TaskCancelWatchError";

  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, {
      ...options,
      isRetryable: true,
      code: "task_cancel_watch_failed",
    });
  }
}

/**
 * A task store holds an entry for this id that it cannot read back, so it can neither admit a new
 * submit of the id nor return the task already there. `JsonFileTaskStore` throws it from
 * `insertIfAbsent` when the task's file exists but does not parse. Remove or repair the entry, or
 * submit under another id.
 *
 * @public
 */
export class TaskStoreUnreadableError extends LoopZeroAgentError {
  override readonly name: string = "TaskStoreUnreadableError";
  readonly taskId: string;

  constructor(message: string, taskId: string, options: { cause?: unknown } = {}) {
    super(message, {
      ...options,
      isRetryable: false,
      code: "task_store_unreadable",
    });
    this.taskId = taskId;
  }
}
