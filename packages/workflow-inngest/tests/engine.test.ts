/**
 * A workflow on Inngest against Inngest's own development server: the same runs as the default
 * engine, through a suspend and a resume.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { Inngest } from "inngest";
import { createServer } from "inngest/node";
import {
  fn,
  Workflow,
  WorkflowAlreadyRunningError,
  type WorkflowHistoryEntry,
  WorkflowResumePayloadError,
  type WorkflowRun,
  WorkflowSnapshotNotFoundError,
} from "loopzero-sdk/workflow";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { onInngest, type RunLogStore } from "../src/index.js";
import { devServerBinary } from "./dev-server-binary.js";

async function freePort(): Promise<number> {
  const server = createTcpServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

/** Makes the store fail for a run, by run id, as a dropped connection would. */
const outages = new Map<string, "before the write" | "after the first write">();

/** A store two processes would share, as JSON. */
function historyStore(): RunLogStore {
  const entries: string[] = [];
  return {
    appendHistory: async (entry) => {
      const outage = outages.get(entry.runId);
      outages.delete(entry.runId);
      if (outage === "before the write") throw new Error("the store is down");
      entries.push(JSON.stringify(entry));
      if (outage === "after the first write") throw new Error("the connection dropped");
    },
    history: async (runId) => {
      const found = entries
        .map((raw) => JSON.parse(raw) as WorkflowHistoryEntry)
        .filter((entry) => entry.runId === runId);
      // A database's round trip, long enough for a second request to read the same state.
      await new Promise((resolve) => setTimeout(resolve, 100));
      return found;
    },
  };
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

const schema = Workflow.create<string, number>({ name: "schema" })
  .suspend({ id: "ask", payloadSchema: z.number() })
  .then<number>(fn<number, number>("double", (n) => n * 2))
  .commit();

const undone: string[] = [];
const order = () =>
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

const longSteps = vi.fn();
const long = Workflow.create<string, string>({ name: "long" })
  .then<string>(
    fn<string, string>("first", (s) => {
      longSteps("first");
      return s;
    }),
  )
  .sleep(2_000, "pause")
  .then<string>(
    fn<string, string>("second", (s) => {
      longSteps("second");
      return s;
    }),
  )
  .commit();

const unrepeated = Workflow.create<string, string>({ name: "unrepeated" })
  .then<string>(fn<string, string>("echo", (s) => s))
  .commit();

let devServer: ChildProcess;
let app: Server;
let client: Inngest;
let engine: ReturnType<typeof workflows>;

function workflows(client: Inngest, store: RunLogStore) {
  return {
    publishing: onInngest(publishing(), { client, store }),
    schema: onInngest(schema, { client, store }),
    order: onInngest(order(), { client, store }),
    long: onInngest(long, { client, store }),
    unrepeated: onInngest(unrepeated, { client, store, retries: 0 }),
  };
}

beforeAll(async () => {
  const ports = await Promise.all(Array.from({ length: 5 }, freePort));
  const [appPort, port, gateway, gatewayGrpc, executorGrpc] = ports.map(String);
  client = new Inngest({ id: "test", isDev: true, baseUrl: `http://127.0.0.1:${port}` });
  engine = workflows(client, historyStore());
  app = createServer({ client, functions: Object.values(engine).map((w) => w.fn) });
  app.listen(Number(appPort), "127.0.0.1");
  await once(app, "listening");
  const appUrl = `http://127.0.0.1:${appPort}/api/inngest`;
  devServer = spawn(
    await devServerBinary(),
    [
      ...["dev", "--no-discovery", "--host", "127.0.0.1", "-u", appUrl, "-p", String(port)],
      ...["--connect-gateway-port", String(gateway)],
      ...["--connect-gateway-grpc-port", String(gatewayGrpc)],
      ...["--connect-executor-grpc-port", String(executorGrpc)],
    ],
    { stdio: "ignore" },
  );
  // Asks the app to register its functions, which works once the server answers.
  await vi.waitFor(async () => expect((await fetch(appUrl, { method: "PUT" })).status).toBe(200), {
    timeout: 60_000,
    interval: 250,
  });
}, 240_000);

afterAll(async () => {
  if (devServer?.exitCode === null) {
    devServer.kill();
    await once(devServer, "exit");
  }
  app?.closeAllConnections();
  app?.close();
});

describe("a workflow on Inngest", { timeout: 60_000 }, () => {
  it("suspends and resumes with the same output shape as the default engine", async () => {
    const suspendedHere = await publishing().run("news");
    const resumedHere = await Workflow.resume<string>({
      workflow: publishing(),
      runId: suspendedHere.id,
      payload: { approved: true },
    });

    const suspended = await engine.publishing.run("news");
    const resumed = await engine.publishing.resume({
      runId: suspended.id,
      payload: { approved: true },
    });

    expect(comparable(suspended)).toEqual(comparable(suspendedHere));
    expect(comparable(resumed)).toEqual(comparable(resumedHere));
    expect(resumed.output).toBe("draft of news, published");
  });

  it("keeps a run suspended when its payload is refused", async () => {
    const { id: runId } = await engine.schema.run("x");

    await expect(engine.schema.resume({ runId, payload: "two" })).rejects.toBeInstanceOf(
      WorkflowResumePayloadError,
    );
    expect((await engine.schema.resume({ runId, payload: 2 })).output).toBe(4);
  });

  it("applies one of two resumes sent at once", async () => {
    const { id: runId } = await engine.schema.run("x");

    const both = await Promise.allSettled([
      engine.schema.resume({ runId, payload: 1 }),
      engine.schema.resume({ runId, payload: 2 }),
    ]);

    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(both.find((r) => r.status === "rejected")).toMatchObject({
      reason: expect.any(WorkflowSnapshotNotFoundError),
    });
  });

  it("refuses to resume a run that never was", async () => {
    await expect(engine.schema.resume({ runId: randomUUID(), payload: 1 })).rejects.toBeInstanceOf(
      WorkflowSnapshotNotFoundError,
    );
  });

  it("refuses a run id that is in progress", async () => {
    const { id: runId } = await engine.schema.run("x");

    await expect(engine.schema.run("x", { runId })).rejects.toBeInstanceOf(
      WorkflowAlreadyRunningError,
    );
  });

  it("reports a failed step and its compensation as the default engine does", async () => {
    const here = await order().run("o1");

    const run = await engine.order.run("o1");

    expect(comparable(run)).toEqual(comparable(here));
    expect(undone).toEqual(["o1", "o1"]);
  });

  it("runs no further step once the caller's signal aborts", async () => {
    const controller = new AbortController();
    const run = engine.long.run("x", { signal: controller.signal });
    await vi.waitFor(() => expect(longSteps).toHaveBeenCalledWith("first"), { timeout: 20_000 });

    controller.abort();

    expect((await run).status).toBe("cancelled");
    // Past the sleep between the two steps.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect(longSteps).not.toHaveBeenCalledWith("second");
  });

  it("sends nothing to Inngest for a run whose signal is already aborted", async () => {
    const send = vi.spyOn(client, "send");
    const run = await engine.long.run("x", { signal: AbortSignal.abort() });

    expect(run.status).toBe("cancelled");
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
  });

  it("ends a suspended run without continuing it when the resume is already aborted", async () => {
    const { id: runId } = await engine.publishing.run("post");
    const run = await engine.publishing.resume({
      runId,
      payload: { decision: "approved" },
      signal: AbortSignal.abort(),
    });

    expect(run.status).toBe("cancelled");
    await expect(engine.publishing.resume({ runId })).rejects.toThrow(
      WorkflowSnapshotNotFoundError,
    );
  });

  it("ends the run as failed when Inngest gives up on a step", async () => {
    const runId = randomUUID();
    outages.set(runId, "after the first write");

    const run = await engine.unrepeated.run("x", { runId });

    expect(run).toMatchObject({ status: "failed", error: { message: "the connection dropped" } });
  });

  it("rejects with the reason when Inngest could not take the run", async () => {
    const runId = randomUUID();
    outages.set(runId, "before the write");

    await expect(engine.unrepeated.run("x", { runId })).rejects.toThrow("the store is down");
    expect((await engine.unrepeated.run("x", { runId })).output).toBe("x");
  });
});
