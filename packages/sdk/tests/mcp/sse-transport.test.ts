import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import { createMcpClient } from "../../src/internal/mcp/client.js";

/** A server on the HTTP+SSE transport of 2024-11-05: answers go to the stream, never to the POST. */
async function startServer(options: { endpoint?: boolean; refuse?: number } = {}) {
  const seen: string[] = [];
  const tokens = new Set<string | undefined>();
  let stream: ServerResponse | undefined;
  let sessions = 0;
  const emit = (event: string, data: string) => stream?.write(`event: ${event}\ndata: ${data}\n\n`);

  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    seen.push(`POST ${req.url} ${method}`);
    const rejected = method === "tools/call" && params.name === "reject";
    res.writeHead(rejected ? 500 : 202).end();
    if (rejected || id === undefined) return;
    const results: Record<string, unknown> = {
      initialize: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "old", version: "1" },
      },
      "tools/list": { tools: [{ name: "ping", inputSchema: { type: "object" } }] },
      "tools/call": { content: [{ type: "text", text: "pong" }] },
    };
    emit("message", JSON.stringify({ jsonrpc: "2.0", id, result: results[method] }));
  };

  const server = createServer((req, res) => {
    tokens.add(req.headers.authorization);
    if (req.method === "POST") return void answer(req, res);
    seen.push(`GET ${req.url}`);
    if (options.refuse !== undefined) return void res.writeHead(options.refuse).end();
    res.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders();
    stream = res;
    sessions += 1;
    if (options.endpoint !== false) emit("endpoint", `/messages?session=${sessions}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/sse`;
  return { url, seen, tokens, emit, drop: () => stream?.destroy() };
}

function connect(url: string, requestTimeoutMs = 5000) {
  const client = createMcpClient("old", {
    type: "sse",
    url,
    headers: { Authorization: "Bearer mine" },
    requestTimeoutMs,
  });
  onTestFinished(() => client.close());
  return client;
}

describe('an MCP server with type "sse"', () => {
  it("is reached through the endpoint its stream names", async () => {
    const server = await startServer();
    const client = connect(server.url);

    await client.initialize();

    expect((await client.listTools()).map((tool) => tool.name)).toEqual(["ping"]);
    expect(await client.callTool("ping", {})).toEqual({
      content: [{ type: "text", text: "pong" }],
    });
    expect(server.seen).toEqual([
      "GET /sse",
      "POST /messages?session=1 initialize",
      "POST /messages?session=1 notifications/initialized",
      "POST /messages?session=1 tools/list",
      "POST /messages?session=1 tools/call",
    ]);
    expect([...server.tokens]).toEqual(["Bearer mine"]);
  });

  it("delivers notifications on the same stream", async () => {
    const server = await startServer();
    const client = connect(server.url);
    await client.initialize();
    const heard = new Promise<string>((resolve) => {
      void client.watchNotifications?.((notification) => resolve(notification.method));
    });

    server.emit(
      "message",
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }),
    );

    expect(await heard).toBe("notifications/tools/list_changed");
    expect(server.seen.filter((line) => line.startsWith("GET"))).toHaveLength(1);
  });

  it("gets a new session when the stream is lost", async () => {
    const server = await startServer();
    const client = connect(server.url);
    await client.initialize();

    server.drop();

    await expect.poll(() => client.listTools().catch(() => [])).toHaveLength(1);
    expect(server.seen).toContain("POST /messages?session=2 initialize");
    expect(server.seen.at(-1)).toBe("POST /messages?session=2 tools/list");
  });

  it("reports a refused stream and a refused message with their status", async () => {
    const closed = await startServer({ refuse: 403 });
    await expect(connect(closed.url).initialize()).rejects.toMatchObject({
      code: "mcp_http_error",
      message: expect.stringContaining("403"),
    });

    const server = await startServer();
    const client = connect(server.url);
    await client.initialize();
    await expect(client.callTool("reject", {})).rejects.toMatchObject({
      code: "mcp_http_error",
      message: expect.stringContaining("500"),
    });
  });

  it("does not wait past the deadline for an endpoint that never comes", async () => {
    const server = await startServer({ endpoint: false });

    await expect(connect(server.url, 200).initialize()).rejects.toMatchObject({
      code: "mcp_timeout",
    });
  });
});
