/**
 * The client side of the Tasks extension (`io.modelcontextprotocol/tasks`, revision 2026-07-28): a
 * server may answer `tools/call` with a task. This follows the task to its end, so the caller of the
 * tool sees a call that took longer.
 *
 * @internal
 */
import {
  Client,
  type ClientOptions,
  ProtocolError,
  type RequestOptions,
} from "@modelcontextprotocol/client";
import { z } from "zod";
import { NetworkError } from "../../errors.js";
import type { McpImplementationInfo } from "../../types/mcp.js";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

/** A result taken as the server wrote it. */
export const ANY_RESULT = z.looseObject({});

const TASK = z.looseObject({
  taskId: z.string().min(1),
  status: z.enum(["working", "input_required", "completed", "cancelled", "failed"]),
  statusMessage: z.string().optional(),
  ttlMs: z.number().nullish(),
  pollIntervalMs: z.number().optional(),
  inputRequests: z.record(z.string(), z.looseObject({ method: z.string() })).optional(),
  result: ANY_RESULT.optional(),
  error: z.looseObject({ code: z.number(), message: z.string() }).optional(),
});
type Task = z.infer<typeof TASK>;
type InputRequest = NonNullable<Task["inputRequests"]>[string];
type Result = Record<string, unknown>;

/** Between polls, when the server suggests no interval. */
const DEFAULT_POLL_MS = 1_000;
/** The longest delay a timer of Node holds. */
const MAX_DELAY_MS = 2 ** 31 - 1;
/** Polls in a row that may fail to get through before the call does. */
const MAX_LOST_POLLS = 3;
/** What a `tasks/cancel` may take: it is a courtesy, and a close waits for it. */
const CANCEL_TIMEOUT_MS = 1_000;

/** What following a task needs from the client that made the call. */
export interface TaskHooks {
  readonly serverName: string;
  /** Aborts when nobody waits for the task any more. Read for each task. */
  signal(): AbortSignal;
  /** Asks the user. Undefined when the client declared no elicitation. */
  readonly elicit?: (params: unknown, signal: AbortSignal) => Promise<unknown>;
}

/** Rejects as soon as `signal` aborts, whatever `work` does. */
async function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort = (): void => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function pause(ms: number, signal: AbortSignal): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const elapsed = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.min(Math.max(ms, 0), MAX_DELAY_MS));
  });
  try {
    await unlessAborted(elapsed, signal);
  } finally {
    clearTimeout(timer);
  }
}

/** One task, from the answer that created it to its end. */
class FollowedTask {
  /** The requests for input already answered; a poll may still show them. */
  private readonly answered = new Set<string>();
  private readonly startedAt = Date.now();
  private readonly signal: AbortSignal;

  constructor(
    private readonly client: Client,
    private task: Task,
    private readonly hooks: TaskHooks,
    private readonly timeout: number | undefined,
  ) {
    this.signal = hooks.signal();
  }

  /** The result of the call. Whatever else ends the wait also cancels the task. */
  async settle(): Promise<Result> {
    try {
      let ended = this.ended();
      while (ended === undefined) {
        await this.answerInput();
        await pause(this.task.pollIntervalMs ?? DEFAULT_POLL_MS, this.signal);
        this.checkTimeToLive();
        await this.poll();
        ended = this.ended();
      }
      return ended;
    } catch (error) {
      // A refusal is the server's own word about the task: there is nothing left to cancel.
      if (error instanceof ProtocolError) throw error;
      await this.cancel();
      if (!this.signal.aborted) throw error;
      throw new NetworkError(this.message("was abandoned: the run ended"), {
        code: "mcp_task_aborted",
        cause: error,
      });
    }
  }

  private message(what: string): string {
    return `MCP ${this.hooks.serverName} task ${this.task.taskId} ${what}`;
  }

  private ended(): Result | undefined {
    const { status, statusMessage, result, error } = this.task;
    if (status === "completed") return result ?? {};
    if (status === "failed") {
      throw new ProtocolError(error?.code ?? -32603, error?.message ?? this.message("failed"));
    }
    if (status !== "cancelled") return undefined;
    const why = statusMessage === undefined ? "" : `: ${statusMessage}`;
    const text = this.message(`was cancelled by the server${why}`);
    return { content: [{ type: "text", text }], isError: true };
  }

  private request(method: string, params: Result, timeout = this.timeout): Promise<Result> {
    const signal = method === "tasks/cancel" ? undefined : this.signal;
    return this.client.request(
      { method, params: { taskId: this.task.taskId, ...params } },
      ANY_RESULT,
      {
        ...(timeout === undefined ? {} : { timeout }),
        ...(signal === undefined ? {} : { signal }),
      },
    );
  }

  /** A task is durable, so a poll that did not get through is tried again at the same pace. */
  private async poll(): Promise<void> {
    for (let lost = 1; ; lost += 1) {
      try {
        this.task = TASK.parse(await this.request("tasks/get", {}));
        return;
      } catch (error) {
        const final = error instanceof ProtocolError || error instanceof z.ZodError;
        if (final || this.signal.aborted || lost === MAX_LOST_POLLS) throw error;
        await pause(this.task.pollIntervalMs ?? DEFAULT_POLL_MS, this.signal);
      }
    }
  }

  /** Counted on this clock from when the task was received, so the two clocks may differ. */
  private checkTimeToLive(): void {
    const { ttlMs } = this.task;
    if (typeof ttlMs !== "number" || Date.now() - this.startedAt <= ttlMs) return;
    throw new NetworkError(this.message(`did not end in its time to live of ${ttlMs}ms`), {
      code: "mcp_task_expired",
    });
  }

  private async answerInput(): Promise<void> {
    if (this.task.status !== "input_required") return;
    for (const [key, request] of Object.entries(this.task.inputRequests ?? {})) {
      if (this.answered.has(key)) continue;
      const answer = await this.answerTo(request);
      this.answered.add(key);
      await this.request("tasks/update", { inputResponses: { [key]: answer } });
    }
  }

  private answerTo({ method, params }: InputRequest): Promise<unknown> {
    const { elicit } = this.hooks;
    if (method !== "elicitation/create" || elicit === undefined) {
      throw new NetworkError(this.message(`asks for ${method}, which this client does not offer`), {
        code: "mcp_task_input_unsupported",
      });
    }
    return unlessAborted(elicit(params, this.signal), this.signal);
  }

  private async cancel(): Promise<void> {
    try {
      await this.request("tasks/cancel", {}, CANCEL_TIMEOUT_MS);
    } catch {
      // The caller gets the reason the wait ended. The server drops the task when its time is up.
    }
  }
}

/** The official client, whose `tools/call` resolves to the result also when the server made a task. */
export class TaskAwareClient extends Client {
  private readonly following = new Set<Promise<unknown>>();

  constructor(
    info: McpImplementationInfo,
    options: ClientOptions,
    private readonly hooks: TaskHooks,
  ) {
    super(info, options);
    this.acceptResultType("tools/call", "task");
    // `callTool` sends through `request`, so the headers it adds and its check of the output schema
    // apply to a task as they do to any other call.
    const send = this.request.bind(this) as (...args: unknown[]) => Promise<Result>;
    this.request = (async (request: { method: string }, ...rest: unknown[]) => {
      if (request.method !== "tools/call" || this.getProtocolEra() !== "modern") {
        return send(request, ...rest);
      }
      const options = rest.at(-1) as RequestOptions | undefined;
      const result = await send(request, ANY_RESULT, options);
      return result.resultType === "task" ? this.follow(result, options?.timeout) : result;
    }) as typeof this.request;
  }

  private async follow(created: Result, timeout: number | undefined): Promise<Result> {
    const settled = new FollowedTask(this, TASK.parse(created), this.hooks, timeout).settle();
    this.following.add(settled);
    try {
      return await settled;
    } finally {
      this.following.delete(settled);
    }
  }

  /** Resolves once every task has ended or been cancelled. Call it after the abort. */
  async tasksLetGo(): Promise<void> {
    await Promise.allSettled(this.following);
  }
}
