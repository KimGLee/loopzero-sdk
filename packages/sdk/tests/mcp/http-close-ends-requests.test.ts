import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { expect, it, onTestFinished } from "vitest";

import { connectMcpServer } from "../../src/mcp.js";

it("close() ends a pending HTTP request at once", async () => {
  let calling: (() => void) | undefined;
  const called = new Promise<void>((resolve) => {
    calling = resolve;
  });
  const server = createServer(async (req, res) => {
    const message = (req.method === "POST" ? await json(req) : {}) as {
      id?: number;
      method?: string;
    };
    if (message.method === "tools/call") return calling?.();
    if (message.id === undefined) return void res.writeHead(202).end();
    const capabilities = { tools: {} };
    const serverInfo = { name: "slow", version: "1" };
    const result = { protocolVersion: "2025-06-18", capabilities, serverInfo };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const client = await connectMcpServer("slow", { type: "http", url, requestTimeoutMs: 30_000 });

  const pending = client.callTool("slow", {});
  const refused = expect(pending).rejects.toMatchObject({
    name: "NetworkError",
    code: "mcp_closed",
  });
  await called;
  await client.close();

  await refused;
}, 5_000);
