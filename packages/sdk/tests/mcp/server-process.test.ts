import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpClient, type McpClient } from "../../src/internal/mcp/client.js";

const open: McpClient[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.close()));
});

/** A 2025 server in one process. `body` runs per message, with `id`, `method` and `reply(result)`. */
function serve(body: string, requestTimeoutMs = 5000): McpClient {
  const script = `
    process.on("SIGTERM", () => globalThis.stubborn || process.exit(0));
    setInterval(() => undefined, 1000);
    let buffer = "";
    process.stdin.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\\n");
      buffer = lines.pop();
      for (const line of lines) {
        const { id, method } = JSON.parse(line);
        const reply = (result) => id === undefined || console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
        ${body}
      }
    });`;
  const client = createMcpClient("srv", {
    type: "stdio",
    command: "node",
    args: ["-e", script],
    protocolVersion: "2025-06-18",
    requestTimeoutMs,
  });
  open.push(client);
  return client;
}

const PID = `reply({ protocolVersion: "2025-06-18", serverInfo: { name: String(process.pid), version: "1" } });`;

function isRunning(client: McpClient): () => boolean {
  const pid = Number(client.serverInfo?.name);
  expect(pid).toBeGreaterThan(0);
  return () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
}

describe("the process of a stdio MCP server", () => {
  it("is killed when a request misses its deadline, even if it ignores SIGTERM", async () => {
    const client = serve(
      `globalThis.stubborn = true; if (method === "initialize") { ${PID} }`,
      1000,
    );
    await client.initialize();
    const running = isRunning(client);

    await expect(client.listTools()).rejects.toMatchObject({ code: "mcp_timeout" });
    await vi.waitFor(() => expect(running()).toBe(false));
  });

  it("is signalled at once on close, without waiting for it to leave by itself", async () => {
    const client = serve(PID);
    await client.initialize();
    const running = isRunning(client);

    const startedAt = performance.now();
    await client.close();
    // The official transport alone gives the server two seconds before the first signal.
    expect(performance.now() - startedAt).toBeLessThan(1500);
    expect(running()).toBe(false);
  });

  it("ends when it floods stdout without finishing a message", async () => {
    const client = serve(
      `if (method === "initialize") { ${PID} } else if (id !== undefined) process.stdout.write("x".repeat(9 * 1024 * 1024));`,
    );
    await client.initialize();
    const running = isRunning(client);

    await expect(client.listTools()).rejects.toMatchObject({ code: "mcp_buffer_overflow" });
    await vi.waitFor(() => expect(running()).toBe(false));
  });

  it("reports a command that does not exist", async () => {
    const client = createMcpClient("ghost", { type: "stdio", command: "loopzero-no-such-command" });
    await expect(client.initialize()).rejects.toMatchObject({
      code: "mcp_crashed",
      message: expect.stringContaining("loopzero-no-such-command"),
    });
  });
});

describe("a server whose initialize reply leaves fields out", () => {
  it("is used, and nothing is made up about it", async () => {
    const headers: (string | null)[] = [];
    const answer: typeof fetch = async (_url, init) => {
      const { id } = JSON.parse(String(init?.body)) as { id?: unknown };
      headers.push(new Headers(init?.headers).get("mcp-protocol-version"));
      return Response.json({ jsonrpc: "2.0", id, result: {} });
    };
    const client = createMcpClient(
      "minimal",
      { type: "http", url: "http://mcp.test", protocolVersion: "2025-06-18" },
      answer,
    );
    open.push(client);
    await client.initialize();

    expect(await client.listTools()).toEqual([]);
    expect(client.serverInfo).toBeUndefined();
    expect(client.protocolVersion).toBeUndefined();
    expect(headers).toEqual([null, null, null]);
  });

  it("hears nothing of elicitation when the pinned revision does not have it", async () => {
    const client = createMcpClient(
      "old",
      {
        type: "stdio",
        command: "node",
        args: [
          "-e",
          `process.stdin.once("data", (d) => { const m = JSON.parse(d); console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", serverInfo: { name: JSON.stringify(m.params.capabilities), version: "1" } } })); })`,
        ],
        protocolVersion: "2025-03-26",
      },
      undefined,
      { onElicitation: async () => ({ action: "cancel" }) },
    );
    open.push(client);
    await client.initialize();
    expect(client.serverInfo?.name).toBe("{}");
  });
});
