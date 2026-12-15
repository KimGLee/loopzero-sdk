/**
 * A workflow on Temporal against Temporal's own development server: the same runs as the default
 * engine, through a suspend, a resume and a worker that goes away.
 */
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, Worker, type WorkflowBundle } from "@temporalio/worker";
import {
  fn,
  Workflow,
  WorkflowAlreadyRunningError,
  WorkflowResumePayloadError,
  type WorkflowRun,
  WorkflowSnapshotNotFoundError,
} from "loopzero-sdk/workflow";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { type AnyWorkflow, createTemporalActivities, onTemporal } from "../src/index.js";

let env: TestWorkflowEnvironment;
let bundle: WorkflowBundle;

beforeAll(async () => {
  env = await TestWorkflowEnvironment.createLocal();
  bundle = await bundleWorkflowCode({
    workflowsPath: fileURLToPath(new URL("../src/workflows.ts", import.meta.url)),
    webpackConfigHook: (config) => ({
      ...config,
      resolve: { ...config.resolve, extensionAlias: { ".js": [".ts", ".js"] } },
    }),
  });
}, 180_000);

afterAll(async () => {
  await env?.teardown();
});

async function startWorker(taskQueue: string, workflow: AnyWorkflow) {
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue,
    workflowBundle: bundle,
    activities: createTemporalActivities([workflow]),
    shutdownGraceTime: 0,
  });
  const running = worker.run();
  return {
    async stop() {
      worker.shutdown();
      await running;
    },
  };
}

/** Run `body` with one worker that knows `workflow`. */
async function withWorker<T>(
  workflow: AnyWorkflow,
  body: (taskQueue: string) => Promise<T>,
): Promise<T> {
  const taskQueue = `q-${randomUUID()}`;
  const worker = await startWorker(taskQueue, workflow);
  try {
    return await body(taskQueue);
  } finally {
    await worker.stop();
  }
}

/** The run without what two executions can never share: its id and its clock. */
function comparable(run: WorkflowRun): unknown {
  const { id: _id, startedAt: _s, endedAt: _e, stepResults, ...rest } = run;
  return { ...rest, stepResults: stepResults.map(({ durationMs: _d, ...r }) => r) };
}

const publishing = () =>
  Workflow.create<string, string>({ name: "publishing" })
    .then<string>(fn<string, string>("draft", (s) => `draft of ${s}`))
    .suspend({ id: "approve", decision: "approved" })
    .sleep(50, "settle")
    .then<string>(fn<string, string>("publish", (s) => `${s}, published`))
    .commit();

describe("a workflow on Temporal", { timeout: 60_000 }, () => {
  it("workflow suspended on temporal resumes with the same output shape as the default engine", async () => {
    const suspendedHere = await publishing().run("news");
    const resumedHere = await Workflow.resume<string>({
      workflow: publishing(),
      runId: suspendedHere.id,
      payload: { approved: true },
    });

    await withWorker(publishing(), async (taskQueue) => {
      const temporal = onTemporal(publishing(), { client: env.client, taskQueue });
      const suspended = await temporal.run("news");
      const resumed = await temporal.resume({ runId: suspended.id, payload: { approved: true } });

      expect(comparable(suspended)).toEqual(comparable(suspendedHere));
      expect(comparable(resumed)).toEqual(comparable(resumedHere));
      expect(resumed.output).toBe("draft of news, published");
    });
  });

  it("keeps a run suspended when its payload is refused", async () => {
    await withWorker(publishing(), async (taskQueue) => {
      const temporal = onTemporal(publishing(), { client: env.client, taskQueue });
      const { id: runId } = await temporal.run("news");

      const refused = temporal.resume({ runId, payload: "yes" });

      await expect(refused).rejects.toBeInstanceOf(WorkflowResumePayloadError);
      expect((await temporal.resume({ runId, payload: { approved: false } })).output).toBe(
        "draft of news",
      );
    });
  });

  it("refuses a payload its schema does not take", async () => {
    const workflow = Workflow.create<string, number>({ name: "schema" })
      .suspend({ id: "ask", payloadSchema: z.number() })
      .then<number>(fn<number, number>("double", (n) => n * 2))
      .commit();
    await withWorker(workflow, async (taskQueue) => {
      const temporal = onTemporal(workflow, { client: env.client, taskQueue });
      const { id: runId } = await temporal.run("x");

      await expect(temporal.resume({ runId, payload: "two" })).rejects.toBeInstanceOf(
        WorkflowResumePayloadError,
      );
      expect((await temporal.resume({ runId, payload: 2 })).output).toBe(4);
    });
  });

  it("refuses to resume a run that ended or never was", async () => {
    await withWorker(publishing(), async (taskQueue) => {
      const temporal = onTemporal(publishing(), { client: env.client, taskQueue });
      const { id: runId } = await temporal.run("news");
      await temporal.resume({ runId, payload: { approved: false } });

      for (const id of [runId, "never"]) {
        await expect(
          temporal.resume({ runId: id, payload: { approved: true } }),
        ).rejects.toBeInstanceOf(WorkflowSnapshotNotFoundError);
      }
    });
  });

  it("refuses a run id that is in progress", async () => {
    await withWorker(publishing(), async (taskQueue) => {
      const temporal = onTemporal(publishing(), { client: env.client, taskQueue });
      const { id: runId } = await temporal.run("news");

      await expect(temporal.run("news", { runId })).rejects.toBeInstanceOf(
        WorkflowAlreadyRunningError,
      );
    });
  });

  it("reports a failed step and its compensation as the default engine does", async () => {
    const undone: string[] = [];
    const build = () =>
      Workflow.create<string, string>({ name: "order" })
        .then<string>(
          fn<string, string>("pay", (s) => s, {
            compensate: (input) => void undone.push(String(input)),
          }),
        )
        .then<string>(
          fn<string, string>("ship", () => {
            throw new Error("no truck");
          }),
        )
        .commit();
    const here = await build().run("o1");

    await withWorker(build(), async (taskQueue) => {
      const run = await onTemporal(build(), { client: env.client, taskQueue }).run("o1");

      expect(comparable(run)).toEqual(comparable(here));
      expect(undone).toEqual(["o1", "o1"]);
    });
  });

  it("gives the step in progress to another worker when its worker shuts down", async () => {
    const calls: string[] = [];
    const build = (worker: string) =>
      Workflow.create<string, string>({ name: "handover" })
        .then<string>(
          fn<string, string>("build", (s) => {
            calls.push(`${worker}:build`);
            return `${s}>build`;
          }),
        )
        .then<string>(
          fn<string, string>("ship", async (s, ctx) => {
            calls.push(`${worker}:ship`);
            if (worker === "a") {
              await new Promise((_, reject) =>
                ctx.signal.addEventListener("abort", () => reject(new Error("stopped"))),
              );
            }
            return `${s}>ship`;
          }),
        )
        .commit();
    const taskQueue = `q-${randomUUID()}`;
    const first = await startWorker(taskQueue, build("a"));
    const run = onTemporal(build("a"), { client: env.client, taskQueue }).run("v1");
    await vi.waitFor(() => expect(calls).toContain("a:ship"), { timeout: 20_000 });

    await first.stop();
    const second = await startWorker(taskQueue, build("b"));
    const { status, output } = await run;
    await second.stop();

    expect({ status, output }).toEqual({ status: "completed", output: "v1>build>ship" });
    expect(calls).toEqual(["a:build", "a:ship", "b:ship"]);
  });

  it("waits a sleep out", async () => {
    const workflow = Workflow.create<string, string>({ name: "nap" })
      .then<string>(fn<string, string>("echo", (s) => s))
      .sleep(1_500, "nap")
      .commit();
    await withWorker(workflow, async (taskQueue) => {
      const run = await onTemporal(workflow, { client: env.client, taskQueue }).run("x");

      expect((run.endedAt ?? 0) - run.startedAt).toBeGreaterThanOrEqual(1_400);
    });
  });

  it("runs a step once when it takes longer than the heartbeat timeout", async () => {
    const calls = vi.fn();
    const workflow = Workflow.create<string, string>({ name: "slow" })
      .then<string>(
        fn<string, string>("work", async (s) => {
          calls();
          await new Promise((resolve) => setTimeout(resolve, 3_000));
          return s;
        }),
      )
      .commit();
    await withWorker(workflow, async (taskQueue) => {
      const options = { client: env.client, taskQueue, heartbeatTimeoutMs: 1_000 };

      expect((await onTemporal(workflow, options).run("x")).output).toBe("x");
      expect(calls).toHaveBeenCalledTimes(1);
    });
  });

  it("cancels the run when the caller's signal aborts", async () => {
    const stopped = vi.fn();
    const started = vi.fn();
    const workflow = Workflow.create<string, string>({ name: "cancel" })
      .then<string>(
        fn<string, string>("wait", async (_s, ctx) => {
          started();
          await new Promise((_, reject) =>
            ctx.signal.addEventListener("abort", () => reject(new Error("stopped"))),
          ).catch((err: unknown) => {
            stopped();
            throw err;
          });
          return "never";
        }),
      )
      .commit();
    await withWorker(workflow, async (taskQueue) => {
      const controller = new AbortController();
      const temporal = onTemporal(workflow, {
        client: env.client,
        taskQueue,
        heartbeatTimeoutMs: 1_000,
      });
      const run = temporal.run("x", { signal: controller.signal });
      await vi.waitFor(() => expect(started).toHaveBeenCalled(), { timeout: 20_000 });

      controller.abort();

      expect((await run).status).toBe("cancelled");
      await vi.waitFor(() => expect(stopped).toHaveBeenCalled(), { timeout: 10_000 });
    });
  });
});
