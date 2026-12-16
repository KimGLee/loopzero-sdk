import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { ClientSideConnection, ndJsonStream } from "@agentclientprotocol/sdk";
import { Agent } from "loopzero-sdk";
import { afterEach, beforeEach, expect, it } from "vitest";
import { serveAcp } from "../src/serve.js";

/*
 * Two ACP sessions served by one agent, in ask mode. A tool call made while session B's prompt runs
 * asks B for permission, and only B: session A did not start that run and cannot answer for it.
 */

let cwd: string;
let server: Server;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "loopzero-acp-shared-"));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(cwd, { recursive: true, force: true });
});

it("asks only the session whose prompt made the tool call", async () => {
  let callTool = false;
  server = createServer((req, res) => {
    req.resume();
    const fn = { name: "probe", arguments: "{}" };
    const delta = callTool
      ? { tool_calls: [{ index: 0, id: "one", type: "function", function: fn }] }
      : { content: "ok" };
    const choices = [{ index: 0, delta, finish_reason: callTool ? "tool_calls" : "stop" }];
    callTool = false;
    res.setHeader("Content-Type", "text/event-stream");
    res.end(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let probeRuns = 0;
  const agent = await Agent.create({
    model: { id: "lmstudio/test", url },
    local: { cwd },
    tools: [
      {
        name: "probe",
        description: "Test",
        inputSchema: { type: "object", properties: {} },
        handler: () => {
          probeRuns += 1;
          return "ok";
        },
      },
    ],
  });
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const serving = serveAcp({ log() {}, agent, stdin, stdout, permissionDefault: "ask" });
  const labels = new Map<string, string>();
  const asked: string[] = [];
  const client = new ClientSideConnection(
    () => ({
      async sessionUpdate() {},
      async requestPermission({ sessionId }) {
        asked.push(labels.get(sessionId) ?? "unknown");
        return { outcome: { outcome: "selected", optionId: "allow" } };
      },
    }),
    ndJsonStream(Writable.toWeb(stdin), Readable.toWeb(stdout) as ReadableStream<Uint8Array>),
  );
  await client.initialize({ protocolVersion: 1, clientCapabilities: {} });

  for (const label of ["A", "B"]) {
    const { sessionId } = await client.newSession({ cwd, mcpServers: [] });
    labels.set(sessionId, label);
    callTool = label === "B";
    await client.prompt({ sessionId, prompt: [{ type: "text", text: label }] });
  }
  stdin.end();
  await serving;
  await agent.dispose();

  expect(asked).toEqual(["B"]);
  expect(probeRuns).toBe(1);
});
