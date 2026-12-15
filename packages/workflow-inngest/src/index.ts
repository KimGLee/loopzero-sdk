/** Run a `loopzero-sdk` workflow on Inngest. */

import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Inngest } from "inngest";
import {
  type Workflow,
  WorkflowAlreadyRunningError,
  type WorkflowOnEngine,
  WorkflowResumePayloadError,
  type WorkflowRun,
  WorkflowSnapshotNotFoundError,
} from "loopzero-sdk/workflow";
import { createWorkflowFunction, eventNames, type RequestData } from "./function.js";
import { answerTo, type LogEntry, type RunLog, type RunLogStore, runLog } from "./run-log.js";

export type { RunLogStore } from "./run-log.js";

const DEFAULT_RETRIES = 3;
const FIRST_POLL_MS = 100;
const LONGEST_POLL_MS = 2_000;

/**
 * The two methods of an `Inngest` client used here. Declared instead of imported so that a project
 * that checks its libraries' types does not need the DOM library, which `inngest`'s own need.
 */
export interface InngestClient {
  send(payload: { name: string; data: Record<string, unknown> }): Promise<unknown>;
  // biome-ignore lint/suspicious/noExplicitAny: Inngest infers both from each other
  createFunction(options: any, handler: any): unknown;
}

export interface InngestWorkflowOptions<TClient extends InngestClient = InngestClient> {
  readonly client: TClient;
  /**
   * Where runs are recorded, shared by the processes that serve the function and the ones that call
   * `run` and `resume`: `PostgresWorkflowSnapshotStore`, or any store with a history.
   */
  readonly store: RunLogStore;
  /**
   * How often Inngest repeats a step whose process died or that could not be run. A step that throws
   * is not repeated: that is its own `retry` policy. Default 3.
   */
  readonly retries?: 0 | 1 | 2 | 3 | 4 | 5 | 10 | 15 | 20;
}

/** A workflow on Inngest. */
export interface InngestWorkflow<TInput, TOutput, TFunction = unknown>
  extends WorkflowOnEngine<TInput, TOutput> {
  /** The function to serve, beside your own, with Inngest's `serve` or `connect`. */
  readonly fn: TFunction;
}

type Answer = Extract<LogEntry, { request: string }>;

function gaveUp(runId: string, reason: string): Error {
  return new Error(
    `Inngest gave up on the request for run "${runId}", which is as it was: ${reason}`,
  );
}

/** Read the log until it answers `request`; `undefined` once `signal` aborts first. */
async function waitForAnswer(
  log: RunLog,
  request: string,
  signal: AbortSignal | undefined,
): Promise<Answer | undefined> {
  for (let wait = FIRST_POLL_MS; ; wait = Math.min(wait * 1.5, LONGEST_POLL_MS)) {
    const answer = answerTo(await log.read(), request);
    if (answer !== undefined || signal?.aborted === true) return answer;
    // An abort ends the wait early; the next turn of the loop acts on it.
    await delay(wait, undefined, signal !== undefined ? { signal } : {}).catch(() => {});
  }
}

/** Run `workflow` on Inngest. */
export function onInngest<TInput, TOutput, TClient extends InngestClient>(
  workflow: Workflow<TInput, TOutput>,
  options: InngestWorkflowOptions<TClient>,
): InngestWorkflow<TInput, TOutput, ReturnType<TClient["createFunction"]>> {
  const { client, store, retries = DEFAULT_RETRIES } = options;
  const { name } = workflow.describe();
  const events = eventNames(name);

  const cancelled = (runId: string, startedAt: number): WorkflowRun => ({
    id: runId,
    name,
    status: "cancelled",
    startedAt,
    endedAt: Date.now(),
    stepResults: [],
    error: { name: "AbortError", message: "the Inngest run was cancelled" },
  });

  /** Record that the run ended, and tell Inngest to stop it. */
  const cancel = async (runId: string, request: string, startedAt: number): Promise<Answer> => {
    const answer: Answer = { type: "ended", request, run: cancelled(runId, startedAt) };
    // In this order a run Inngest has yet to take finds the answer and does not start.
    await runLog(store, name, runId).append(answer);
    await client.send({ name: events.cancel, data: { runId } });
    return answer;
  };

  const ask = async (
    event: string,
    data: Omit<RequestData, "request">,
    signal: AbortSignal | undefined,
  ): Promise<Answer> => {
    const request = randomUUID();
    const startedAt = Date.now();
    // Sent anyway, Inngest could run a step before the cancellation reached it.
    if (signal?.aborted === true) return cancel(data.runId, request, startedAt);
    await client.send({ name: event, data: { ...data, request } });
    const answer = await waitForAnswer(runLog(store, name, data.runId), request, signal);
    return answer ?? cancel(data.runId, request, startedAt);
  };

  return {
    fn: createWorkflowFunction(workflow, {
      client: client as unknown as Inngest.Any,
      store,
      retries,
    }) as unknown as ReturnType<TClient["createFunction"]>,
    async run(input, runOptions = {}) {
      const runId = runOptions.runId ?? randomUUID();
      // The id may belong to a run in progress, which this call must not end.
      if (runOptions.signal?.aborted === true) {
        return cancelled(runId, Date.now()) as WorkflowRun<TOutput>;
      }
      const answer = await ask(events.run, { runId, input }, runOptions.signal);
      if ("run" in answer) return answer.run as WorkflowRun<TOutput>;
      if (answer.type === "gave-up") throw gaveUp(runId, answer.message);
      throw new WorkflowAlreadyRunningError(name, runId);
    },
    async resume({ runId, payload, signal }) {
      const answer = await ask(events.resume, { runId, payload }, signal);
      if ("run" in answer) return answer.run as WorkflowRun<TOutput>;
      if (answer.type === "gave-up") throw gaveUp(runId, answer.message);
      if (answer.type === "not-applied") throw new WorkflowSnapshotNotFoundError(runId);
      throw new WorkflowResumePayloadError(runId, answer.stepId, answer.message);
    },
  };
}
