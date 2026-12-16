import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { trace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Agent } from "../../src/index.js";
import { useTempCwd } from "../helpers/temp-workspace.js";

useTempCwd();

/* A cloud send emits the agent.send span TelemetrySettings promises, as a local send does. */

let server: Server;
const exporter = new InMemorySpanExporter();
let provider: BasicTracerProvider;

beforeEach(async () => {
  exporter.reset();
  provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  trace.setGlobalTracerProvider(provider);
  server = createServer((req, res) => {
    req.resume();
    if (req.url === "/v1/agents") {
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"agentId":"agent-1234"}');
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end('event: result\ndata: {"status":"finished","result":"ok"}\n\n');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("LOOPZERO_API_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  trace.disable();
  await provider.shutdown();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

it("ends one agent.send span per cloud send, carrying the run status", async () => {
  const agent = await Agent.create({
    apiKey: "x".repeat(20),
    model: "gpt-4o",
    cloud: {},
    telemetry: { enabled: true },
  });

  const result = await (await agent.send("hi")).wait();
  await agent.dispose();

  expect(result.status).toBe("finished");
  const sendSpans = exporter.getFinishedSpans().filter((span) => span.name === "agent.send");
  expect(sendSpans).toHaveLength(1);
  expect(sendSpans[0]?.attributes).toMatchObject({
    agentId: "agent-1234",
    "run.status": "finished",
  });
});
