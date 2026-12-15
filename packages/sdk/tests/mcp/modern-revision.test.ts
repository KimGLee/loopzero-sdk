import { fileURLToPath } from "node:url";
import { createMcpHandler, type McpHttpHandler } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpClient, type McpClient } from "../../src/internal/mcp/client.js";
import type { McpServerNotification } from "../../src/internal/mcp/notifications.js";
import type { McpServerConfig } from "../../src/types/mcp.js";
import { probeServer } from "./modern-server.mjs";

const SERVER = fileURLToPath(new URL("./modern-server.mjs", import.meta.url));
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function client(...args: Parameters<typeof createMcpClient>): McpClient {
  const created = createMcpClient(...args);
  cleanups.push(() => created.close());
  return created;
}

const stdio = (legacy: "reject" | "serve", extra: Partial<McpServerConfig> = {}) =>
  ({ type: "stdio", command: "node", args: [SERVER, legacy], ...extra }) as McpServerConfig;

/** A 2026-only server behind `fetch`. `requests` has the method of each POST, in order. */
function http(): { config: McpServerConfig; handler: McpHttpHandler; fetch: typeof fetch } {
  const handler = createMcpHandler(probeServer, { legacy: "reject" });
  cleanups.push(() => handler.close());
  return {
    config: { type: "http", url: "http://mcp.test/mcp" },
    handler,
    fetch: (url, init) => handler.fetch(new Request(url, init)),
  };
}

describe("a server that speaks only revision 2026-07-28", () => {
  it("lists and calls tools over stdio", async () => {
    const server = client("probe", stdio("reject"));
    await server.initialize();

    expect(server.protocolVersion).toBe("2026-07-28");
    expect(server.serverInfo).toMatchObject({ name: "probe", version: "3.1.0" });
    expect((await server.listTools()).map((tool) => tool.name)).toContain("add");
    expect((await server.callTool("add", { a: 1, b: 2 })).content).toEqual([
      { type: "text", text: "3" },
    ]);
  });

  it("lists and calls tools over Streamable HTTP", async () => {
    const { config, fetch } = http();
    const server = client("probe", config, fetch);
    await server.initialize();

    expect(server.protocolVersion).toBe("2026-07-28");
    expect((await server.listTools()).map((tool) => tool.name)).toContain("add");
    expect((await server.callTool("add", { a: 2, b: 2 })).content).toEqual([
      { type: "text", text: "4" },
    ]);
  });

  it("can be pinned", async () => {
    const server = client("probe", stdio("reject", { protocolVersion: "2026-07-28" }));
    await server.initialize();
    expect(server.protocolVersion).toBe("2026-07-28");
  });

  it("refuses a pin to an older revision with a typed error", async () => {
    const server = client("probe", stdio("reject", { protocolVersion: "2025-06-18" }));
    await expect(server.initialize()).rejects.toMatchObject({ code: "mcp_protocol_unsupported" });
  });

  it("asks the user through the elicitation handler", async () => {
    const asked: string[] = [];
    const server = client("probe", stdio("reject"), undefined, {
      onElicitation: async ({ message }) => {
        asked.push(message);
        return { action: "accept", content: { who: "Ada" } };
      },
    });
    await server.initialize();

    expect((await server.callTool("greet", {})).content).toEqual([
      { type: "text", text: "hello Ada" },
    ]);
    expect(asked).toEqual(["Who?"]);
  });

  it("sends only the log records at the level that was set", async () => {
    const seen: McpServerNotification[] = [];
    const server = client("probe", stdio("reject"));
    await server.initialize();
    await server.watchNotifications?.((notification) => void seen.push(notification));
    await server.call?.("logging/setLevel", { level: "warning" });
    await server.callTool("work", {});

    const logs = seen.flatMap((n) => (n.kind === "log_message" ? [n.data] : []));
    expect(logs).toEqual(["a problem"]);
  });

  it("tells a watcher that a subscribed resource changed, until it is unsubscribed", async () => {
    const { config, handler, fetch } = http();
    const updates: string[] = [];
    const server = client("probe", config, fetch);
    await server.initialize();
    await server.call?.("resources/subscribe", { uri: "note://1" });
    await server.watchNotifications?.((n) => {
      if (n.kind === "resource_updated") updates.push(n.uri);
      if (n.kind === "tool_list_changed") updates.push("tools");
    });

    handler.notify.resourceUpdated("note://1");
    await vi.waitFor(() => expect(updates).toEqual(["note://1"]));

    await server.call?.("resources/unsubscribe", { uri: "note://1" });
    handler.notify.resourceUpdated("note://1");
    handler.notify.toolsChanged();
    await vi.waitFor(() => expect(updates.at(-1)).toBe("tools"));
    expect(updates).toEqual(["note://1", "tools"]);
  });

  it("subscribes a resource while the watcher is already listening", async () => {
    const { config, handler, fetch } = http();
    const updates: string[] = [];
    const server = client("probe", config, fetch);
    await server.initialize();
    await server.watchNotifications?.((n) => {
      if (n.kind === "resource_updated") updates.push(n.uri);
    });
    await server.call?.("resources/subscribe", { uri: "note://1" });

    handler.notify.resourceUpdated("note://1");
    await vi.waitFor(() => expect(updates).toEqual(["note://1"]));
  });

  it.each([
    ["mcp_notification_stream_unsupported", "refuses the stream"],
    ["mcp_notification_stream_failed", "drops the connection"],
  ])("rejects a watcher with %s when the server %s", async (code, how) => {
    const { config, fetch } = http();
    const server = client("probe", config, async (url, init) => {
      const { id, method } = JSON.parse(String(init?.body)) as { id?: unknown; method: string };
      if (method !== "subscriptions/listen") return fetch(url, init);
      if (how === "drops the connection") throw new Error("ECONNRESET");
      const error = { code: -32601, message: "Method not found" };
      return Response.json({ jsonrpc: "2.0", id, error });
    });
    await server.initialize();
    await expect(server.watchNotifications?.(() => undefined)).rejects.toMatchObject({ code });
  });

  it("reports a notification stream that ended and could not be opened again", async () => {
    const { config, handler, fetch } = http();
    let down = false;
    const lost = vi.fn();
    const server = client("probe", config, (url, init) =>
      down ? Promise.reject(new Error("ECONNREFUSED")) : fetch(url, init),
    );
    await server.initialize();
    await server.watchNotifications?.(() => undefined, lost);

    down = true;
    await handler.close();
    await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce(), { timeout: 5000 });
    expect(lost.mock.calls[0]?.[0]).toMatchObject({ code: "mcp_notification_stream_lost" });
  });
});

describe("finding out which revision a server speaks", () => {
  it("prefers 2026-07-28 on a server that speaks both", async () => {
    const server = client("both", stdio("serve"));
    await server.initialize();
    expect(server.protocolVersion).toBe("2026-07-28");
  });

  it("uses the pinned 2025 revision on a server that speaks both", async () => {
    const server = client("both", stdio("serve", { protocolVersion: "2025-06-18" }));
    await server.initialize();
    expect(server.protocolVersion).toBe("2025-06-18");
    expect((await server.callTool("add", { a: 1, b: 1 })).content).toEqual([
      { type: "text", text: "2" },
    ]);
  });

  it("connects to a 2025 server that exits on any message before initialize", async () => {
    const strict = `
      let ready = false;
      require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method } = JSON.parse(line);
        if (!ready && method !== "initialize") process.exit(1);
        ready = true;
        const result = method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } }
          : { tools: [{ name: "only", inputSchema: { type: "object" } }] };
        if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      });`;
    const server = client("strict", { type: "stdio", command: "node", args: ["-e", strict] });
    await server.initialize();
    expect(server.protocolVersion).toBe("2025-06-18");
    expect((await server.listTools()).map((tool) => tool.name)).toEqual(["only"]);
  });

  it("does not ask again when a 2025 server comes back after a drop", async () => {
    const methods = `
      const seen = [];
      require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method } = JSON.parse(line);
        seen.push(method);
        if (method === "die") process.exit(0);
        const result = method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "s", version: "1" } }
          : { seen };
        if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      });`;
    const server = client("again", { type: "stdio", command: "node", args: ["-e", methods] });
    await server.initialize();
    await expect(server.call?.("die", {})).rejects.toMatchObject({ code: "mcp_disconnected" });

    expect(await server.call?.("seen", {})).toEqual({
      result: { seen: ["initialize", "notifications/initialized", "seen"] },
    });
  });

  it("reports the server's refusal of a tool list instead of an empty list", async () => {
    const refusing = `
      require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method } = JSON.parse(line);
        const reply = method === "initialize"
          ? { result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "s", version: "1" } } }
          : { error: { code: -32603, message: "no database" } };
        if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, ...reply }));
      });`;
    const server = client("refusing", { type: "stdio", command: "node", args: ["-e", refusing] });
    await server.initialize();
    await expect(server.listTools()).rejects.toMatchObject({
      code: "mcp_rpc_error",
      message: expect.stringContaining("no database"),
    });
  });
});
