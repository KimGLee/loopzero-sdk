import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpClient, type McpClient } from "../../src/internal/mcp/client.js";
import type { McpClientHooks } from "../../src/internal/mcp/elicitation.js";

const EXTENSION = "io.modelcontextprotocol/tasks";
const ELICITATION = {
  method: "elicitation/create",
  params: {
    mode: "form",
    message: "Ship it?",
    requestedSchema: { type: "object", properties: { ok: { type: "boolean" } } },
  },
};
const done = { status: "completed", result: { content: [{ type: "text", text: "shipped" }] } };

interface Sent {
  method: string;
  params: Record<string, unknown>;
}
type Answer = Record<string, unknown> | (() => Response | Promise<Response>);

const clients: McpClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

/**
 * A 2026-07-28 server whose only tool becomes a task, shaped after the examples of the Tasks
 * specification of that revision. Each poll takes the next of `polls`; the last one repeats.
 */
async function serverWithTask(polls: Answer[], hooks: McpClientHooks = {}, task = {}, tool = {}) {
  const sent: Sent[] = [];
  const at = "2026-07-28T10:30:00Z";
  const base = { taskId: "t1", createdAt: at, lastUpdatedAt: at, ttlMs: 60_000, ...task };
  const answers: Record<string, () => Answer> = {
    "server/discover": () => ({
      supportedVersions: ["2026-07-28"],
      capabilities: { tools: {}, extensions: { [EXTENSION]: {} } },
      ttlMs: 0,
      cacheScope: "private",
    }),
    "tools/list": () => ({
      tools: [{ name: "ship", inputSchema: { type: "object" }, ...tool }],
      ttlMs: 0,
      cacheScope: "private",
    }),
    "tools/call": () => ({ ...base, pollIntervalMs: 1, status: "working", resultType: "task" }),
    "tasks/get": () => (polls.length > 1 ? polls.shift() : polls[0]) as Answer,
    "tasks/update": () => ({}),
    "tasks/cancel": () => ({}),
  };
  const client = createMcpClient(
    "probe",
    { type: "http", url: "http://mcp.test/mcp" },
    async (_url, init) => {
      const { id, method, params } = JSON.parse(String(init?.body)) as Sent & { id: number };
      sent.push({ method, params });
      const answer = answers[method]?.() ?? {};
      if (typeof answer === "function") return answer();
      const shape = method === "tasks/get" ? { ...base, pollIntervalMs: 1 } : {};
      const result = { resultType: "complete", ...shape, ...answer };
      return Response.json({ jsonrpc: "2.0", id, result });
    },
    hooks,
  );
  clients.push(client);
  await client.initialize();
  const of = (method: string) => sent.filter((request) => request.method === method);
  return { client, of };
}

describe("a tool call the server turned into a task", () => {
  it("resolves to the result of the task", async () => {
    const { client, of } = await serverWithTask([{ status: "working" }, done]);

    expect((await client.callTool("ship", {})).content).toEqual([
      { type: "text", text: "shipped" },
    ]);
    expect(of("tasks/get")).toHaveLength(2);
  });

  it("declares the extension on the call", async () => {
    const { client, of } = await serverWithTask([done]);
    await client.callTool("ship", {});

    const meta = of("tools/call")[0]?.params._meta as Record<string, unknown>;
    expect(meta["io.modelcontextprotocol/clientCapabilities"]).toMatchObject({
      extensions: { [EXTENSION]: {} },
    });
  });

  it("waits for the user's answer, sends it and goes on", async () => {
    const asks = { status: "input_required", inputRequests: { confirm: ELICITATION } };
    const onElicitation = vi.fn(async () => ({ action: "accept" as const, content: { ok: true } }));
    const { client, of } = await serverWithTask([asks, done], { onElicitation });

    expect((await client.callTool("ship", {})).content).toEqual([
      { type: "text", text: "shipped" },
    ]);
    expect(onElicitation).toHaveBeenCalledWith(
      expect.objectContaining({ serverName: "probe", message: "Ship it?" }),
      expect.anything(),
    );
    expect(of("tasks/update").map(({ params }) => params)).toMatchObject([
      {
        taskId: "t1",
        inputResponses: { confirm: { action: "accept", content: { ok: true } } },
      },
    ]);
  });

  it("asks once while the server has not taken the answer in yet", async () => {
    const asks = { status: "input_required", inputRequests: { confirm: ELICITATION } };
    const onElicitation = vi.fn(async () => ({ action: "decline" as const }));
    const { client } = await serverWithTask([asks, asks, asks, done], { onElicitation });
    await client.callTool("ship", {});

    expect(onElicitation).toHaveBeenCalledOnce();
  });

  it("cancels a task that asks for something the client never offered", async () => {
    const asks = {
      status: "input_required",
      inputRequests: { think: { method: "sampling/createMessage", params: {} } },
    };
    const { client, of } = await serverWithTask([asks]);

    await expect(client.callTool("ship", {})).rejects.toMatchObject({
      code: "mcp_task_input_unsupported",
      message: expect.stringContaining("sampling/createMessage"),
    });
    expect(of("tasks/cancel")[0]?.params).toMatchObject({ taskId: "t1" });
  });

  it("tells the model why the task failed", async () => {
    const error = { code: -32603, message: "no disk left" };
    const { client } = await serverWithTask([{ status: "failed", error }]);

    expect(await client.callTool("ship", {})).toEqual({
      content: [{ type: "text", text: "no disk left" }],
      isError: true,
    });
  });

  it("tells the model that the server cancelled the task", async () => {
    const cancelled = { status: "cancelled", statusMessage: "by an operator" };
    const { client, of } = await serverWithTask([cancelled]);

    expect(await client.callTool("ship", {})).toMatchObject({
      content: [{ type: "text", text: expect.stringContaining("by an operator") }],
      isError: true,
    });
    expect(of("tasks/cancel")).toEqual([]);
  });

  it("cancels the task when the run is aborted", async () => {
    const run = new AbortController();
    const { client, of } = await serverWithTask([{ status: "working" }], { signal: run.signal });
    const call = client.callTool("ship", {});
    const failed = expect(call).rejects.toMatchObject({ code: "mcp_task_aborted" });
    await vi.waitFor(() => expect(of("tasks/get").length).toBeGreaterThan(0));
    run.abort();

    await failed;
    expect(of("tasks/cancel")).toHaveLength(1);
  });

  it("cancels the task before it closes, also under an unanswered question", async () => {
    const asks = { status: "input_required", inputRequests: { confirm: ELICITATION } };
    const onElicitation = vi.fn(() => new Promise<never>(() => undefined));
    const { client, of } = await serverWithTask([asks], { onElicitation });
    const call = client.callTool("ship", {});
    const failed = expect(call).rejects.toMatchObject({ code: "mcp_closed" });
    await vi.waitFor(() => expect(onElicitation).toHaveBeenCalled());
    await client.close();

    await failed;
    expect(of("tasks/cancel")).toHaveLength(1);
  });

  it("gives up once the task outlived its time to live", async () => {
    const { client, of } = await serverWithTask(
      [{ status: "working", ttlMs: 30 }],
      {},
      { ttlMs: 30 },
    );

    await expect(client.callTool("ship", {})).rejects.toMatchObject({ code: "mcp_task_expired" });
    expect(of("tasks/cancel")).toHaveLength(1);
  });

  it("keeps polling after a poll that did not get through", async () => {
    const down = () => new Response("bad gateway", { status: 502 });
    const { client } = await serverWithTask([down, down, done]);

    expect((await client.callTool("ship", {})).content).toEqual([
      { type: "text", text: "shipped" },
    ]);
  });

  it("fails when the server stays unreachable", async () => {
    const { client, of } = await serverWithTask([() => new Response("down", { status: 502 })]);

    await expect(client.callTool("ship", {})).rejects.toThrow(/502/);
    expect(of("tasks/get")).toHaveLength(3);
  });

  it("checks the result of the task against the tool's output schema", async () => {
    const outputSchema = { type: "object", properties: { id: { type: "number" } } };
    const { client } = await serverWithTask([done], {}, {}, { outputSchema });
    await client.listTools();

    expect(await client.callTool("ship", {})).toMatchObject({
      content: [{ text: expect.stringContaining("output schema") }],
      isError: true,
    });
  });
});
