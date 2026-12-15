/**
 * The Temporal workflow every LoopZero workflow runs as. It keeps the cursor and nothing else: each
 * step is one activity, a sleep is a Temporal timer, and a suspended run waits for an update.
 *
 * Runs in Temporal's sandbox, so it imports only `@temporalio/workflow`, and its sequence of
 * commands must stay the same for runs that are already in progress.
 */

import {
  ActivityFailure,
  ApplicationFailure,
  allHandlersFinished,
  condition,
  defineUpdate,
  proxyActivities,
  setHandler,
  sleep,
  workflowInfo,
} from "@temporalio/workflow";
import type { WorkflowAdvance, WorkflowCursor, WorkflowRun } from "loopzero-sdk/workflow";
import {
  type LoopZeroActivities,
  type LoopZeroWorkflowArgs,
  NOT_SUSPENDED,
  PAYLOAD_REFUSED,
  RESUME_UPDATE,
  SETTLED_UPDATE,
} from "./protocol.js";

const settledUpdate = defineUpdate<WorkflowRun>(SETTLED_UPDATE);
const resumeUpdate = defineUpdate<WorkflowRun, [unknown]>(RESUME_UPDATE);

const DEFAULT_STEP_TIMEOUT_MS = 3_600_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 10_000;

/** The outcome a client waits for: the run as it suspended or ended, or why a resume was refused. */
type Settled = { run: WorkflowRun } | { refused: ApplicationFailure };

/** The failure of a resume whose payload the workflow does not take, if `err` is one. */
function refusal(err: unknown): ApplicationFailure | undefined {
  if (!(err instanceof ActivityFailure)) return undefined;
  const { cause } = err;
  return cause instanceof ApplicationFailure && cause.type === PAYLOAD_REFUSED ? cause : undefined;
}

export async function loopzeroWorkflow(args: LoopZeroWorkflowArgs): Promise<WorkflowRun> {
  const { workflowName, input, step } = args;
  const runId = workflowInfo().workflowId;
  const { loopzeroAdvance } = proxyActivities<LoopZeroActivities>({
    startToCloseTimeout: step.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS,
    heartbeatTimeout: step.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS,
  });

  let settled: Settled | undefined;
  let resume: { payload: unknown } | undefined;

  const settledRun = async (): Promise<WorkflowRun> => {
    await condition(() => settled !== undefined);
    if (settled !== undefined && "run" in settled) return settled.run;
    throw (settled as { refused: ApplicationFailure }).refused;
  };
  setHandler(settledUpdate, settledRun);
  setHandler(
    resumeUpdate,
    (payload: unknown) => {
      resume = { payload };
      settled = undefined;
      return settledRun();
    },
    {
      validator: (_payload: unknown) => {
        if (settled !== undefined && !("run" in settled && settled.run.status !== "suspended")) {
          return;
        }
        throw ApplicationFailure.nonRetryable(`run "${runId}" is not suspended`, NOT_SUSPENDED);
      },
    },
  );

  const advance = async (
    cursor: WorkflowCursor | undefined,
    given: { payload?: unknown; slept?: boolean },
  ): Promise<WorkflowAdvance> =>
    loopzeroAdvance({ workflowName, runId, input, ...(cursor ? { cursor } : {}), ...given });

  /** Wait for resumes until one is taken. A refused one is answered, and the run stays suspended. */
  const resumed = async (cursor: WorkflowCursor): Promise<WorkflowAdvance> => {
    for (;;) {
      await condition(() => resume !== undefined);
      const payload = resume?.payload;
      resume = undefined;
      try {
        return await advance(cursor, { payload });
      } catch (err) {
        const refused = refusal(err);
        if (refused === undefined) throw err;
        settled = { refused };
      }
    }
  };

  let at = await advance(undefined, {});
  while (at.status !== "ended") {
    if (at.status === "suspended") {
      settled = { run: at.run };
      at = await resumed(at.cursor);
      continue;
    }
    const { sleepMs } = at.cursor;
    if (sleepMs !== undefined) await sleep(sleepMs);
    at = await advance(at.cursor, { slept: sleepMs !== undefined });
  }
  settled = { run: at.run };
  await condition(allHandlersFinished);
  return at.run;
}
