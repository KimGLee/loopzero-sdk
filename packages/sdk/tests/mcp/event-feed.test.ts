import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFileMcpEventCursors,
  createMcpEventSubscriber,
  type McpEventOccurrence,
  type McpEventWatchOptions,
} from "../../src/mcp-events.js";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Json = Record<string, unknown>;
type Answer = Json | (() => Response | Promise<Response>);

/** The wire examples of SEP-3415, numbered. */
const event = (n: number): Json => ({
  eventId: `evt_${n}`,
  name: "email.received",
  timestamp: "2026-02-19T15:30:00Z",
  data: { messageId: `msg_${n}` },
});
const batch = (cursor: string | null, events: Json[] = [], more: Json = {}): Json => ({
  events,
  cursor,
  truncated: false,
  hasMore: false,
  nextPollMs: 1,
  ...more,
});
const refusal = (code: number, message: string) => () =>
  Response.json({ jsonrpc: "2.0", id: 0, error: { code, message } });

const FIXED: Record<string, Json> = {
  "server/discover": {
    supportedVersions: ["2026-07-28"],
    capabilities: { extensions: { "io.modelcontextprotocol/events": {} } },
    ttlMs: 0,
    cacheScope: "private",
  },
};

interface Stream {
  readonly params: Json;
  send(method: string, params?: Json): void;
  end(): void;
}

/** The answer to one `events/stream`, already confirmed, with a handle to push through it. */
function openStream(id: number, params: Json, signal?: AbortSignal | null): [Stream, Response] {
  const pipe = new TransformStream<Uint8Array, Uint8Array>(undefined, undefined, {
    highWaterMark: 100,
  });
  const writer = pipe.writable.getWriter();
  const _meta = { "io.modelcontextprotocol/subscriptionId": id };
  const stream: Stream = {
    params,
    send(method, more = {}) {
      const message = {
        jsonrpc: "2.0",
        method: `notifications/events/${method}`,
        params: { ...more, _meta },
      };
      void writer.write(new TextEncoder().encode(`data: ${JSON.stringify(message)}\n\n`));
    },
    end: () => void writer.close(),
  };
  writer.closed.catch(() => undefined);
  signal?.addEventListener("abort", () => void writer.abort(signal.reason).catch(() => undefined));
  stream.send("active", { cursor: params.cursor ?? "start", truncated: false, heartbeatMs: 40 });
  const headers = { "content-type": "text/event-stream" };
  return [stream, new Response(pipe.readable, { headers })];
}

/** A 2026-07-28 server with the Events extension. `answers` serve `events/poll` in turn. */
function server(answers: Answer[], delivery: string[] = ["poll"], inputSchema: Json = {}) {
  const polls: Json[] = [];
  const headers: Headers[] = [];
  const streams: Stream[] = [];
  const listed = { events: [{ name: "email.received", delivery, inputSchema }] };
  const reply = async (id: number, answer: Answer): Promise<Response> => {
    if (typeof answer !== "function") {
      return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...answer } });
    }
    const response = await answer();
    return response.ok ? Response.json({ ...((await response.json()) as Json), id }) : response;
  };
  const fetch = async (_url: unknown, init?: RequestInit): Promise<Response> => {
    const { id, method, params } = JSON.parse(String(init?.body)) as Json & { id: number };
    switch (method) {
      case "events/stream": {
        const [stream, response] = openStream(id, params as Json, init?.signal);
        streams.push(stream);
        return response;
      }
      case "events/poll":
        polls.push(params as Json);
        headers.push(new Headers(init?.headers));
        return reply(id, (answers.length > 1 ? answers.shift() : answers[0]) as Answer);
      case "events/list":
        return reply(id, listed);
      default:
        return reply(id, FIXED[String(method)] ?? {});
    }
  };
  return { polls, headers, streams, fetch: fetch as typeof globalThis.fetch };
}

async function watch(
  fetch: typeof globalThis.fetch,
  options: Partial<McpEventWatchOptions> = {},
): Promise<{ got: McpEventOccurrence[]; ids: () => string[]; close: () => Promise<void> }> {
  const got: McpEventOccurrence[] = [];
  const subscriber = createMcpEventSubscriber({
    server: { type: "http", url: "http://mcp.test/mcp" },
    name: "mail",
    fetch,
  });
  cleanups.push(() => subscriber.close());
  const watched = await subscriber.watch({
    event: "email.received",
    minPollMs: 1,
    onEvent: (received) => void got.push(received),
    ...options,
  });
  return { got, ids: () => got.map(({ eventId }) => eventId), close: () => watched.close() };
}

async function cursorFile() {
  const dir = await mkdtemp(join(tmpdir(), "mcp-cursors-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return () => createFileMcpEventCursors(join(dir, "cursors.json"));
}

describe("watching an MCP event by poll", () => {
  it("mcp events poll mode resumes from the persisted cursor after restart", async () => {
    const cursors = await cursorFile();
    const first = server([batch("c0"), batch("c1", [event(1)])]);
    const before = await watch(first.fetch, { cursors: cursors() });
    await vi.waitFor(() => expect(before.ids()).toEqual(["evt_1"]));
    await before.close();

    const second = server([batch("c2", [event(2)]), batch("c2")]);
    const after = await watch(second.fetch, { cursors: cursors() });

    await vi.waitFor(() => expect(after.ids()).toEqual(["evt_2"]));
    expect(first.polls[0]).toMatchObject({ name: "email.received", cursor: null });
    expect(second.polls[0]).toMatchObject({ cursor: "c1" });
  });

  it("gives the app the event without the fields of the protocol", async () => {
    const { got } = await watch(server([batch("c1", [event(1)]), batch("c1")]).fetch);

    expect(got).toEqual([event(1)]);
  });

  it("keeps apart the positions of the same event with other arguments", async () => {
    const cursors = await cursorFile();
    const first = server([batch("c1")]);
    await (await watch(first.fetch, { cursors: cursors(), arguments: { from: "a" } })).close();
    const second = server([batch("c2")]);
    await watch(second.fetch, { cursors: cursors(), arguments: { from: "b" } });

    expect(second.polls[0]).toMatchObject({ cursor: null });
  });

  it("refuses a cursor file it cannot read, and leaves it alone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcp-cursors-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "cursors.json");
    await writeFile(path, "[1, 2]");
    const cursors = createFileMcpEventCursors(path);

    await expect(watch(server([batch("c1")]).fetch, { cursors })).rejects.toMatchObject({
      code: "mcp_event_cursors_invalid",
    });
    expect(await readFile(path, "utf8")).toBe("[1, 2]");
  });

  it("drops an event that is sent twice", async () => {
    const { fetch } = server([
      batch("c1", [event(1)]),
      batch("c2", [event(1), event(2)]),
      batch("c2"),
    ]);
    const { ids } = await watch(fetch);

    await vi.waitFor(() => expect(ids()).toEqual(["evt_1", "evt_2"]));
  });

  it("does not move past an event while the app works on it", async () => {
    const cursors = { get: async () => undefined, set: vi.fn(async () => undefined) };
    let finish = (): void => undefined;
    const working = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const onEvent = vi.fn(() => working);
    const { fetch } = server([batch("c0"), batch("c1", [event(1)]), batch("c1")]);
    await watch(fetch, { cursors, onEvent });
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalled());

    expect(cursors.set).not.toHaveBeenCalledWith(expect.anything(), "c1");
    finish();
    await vi.waitFor(() => expect(cursors.set).toHaveBeenCalledWith(expect.anything(), "c1"));
  });

  it("tries the app again, then reports the event and goes on", async () => {
    const onError = vi.fn();
    const onEvent = vi.fn(async ({ eventId }: McpEventOccurrence) => {
      if (eventId === "evt_1") throw new Error("no room");
    });
    const { fetch } = server([batch("c1"), batch("c2", [event(1), event(2)]), batch("c2")]);
    await watch(fetch, { onEvent, onError });

    await vi.waitFor(() => expect(onEvent).toHaveBeenLastCalledWith(event(2)), { timeout: 3000 });
    expect(onEvent).toHaveBeenCalledTimes(4);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "mcp_event_not_handled",
        message: expect.stringContaining("no room"),
      }),
    );
  });

  it("says when the server skipped events", async () => {
    const onGap = vi.fn();
    await watch(server([batch("c9", [], { truncated: true }), batch("c9")]).fetch, { onGap });

    expect(onGap).toHaveBeenCalledOnce();
  });

  it("reports a failed poll and asks again from the same position", async () => {
    const onError = vi.fn();
    const down = () => new Response("down", { status: 503 });
    const { fetch, polls } = server([batch("c1"), down, batch("c2", [event(1)]), batch("c2")]);
    const { ids } = await watch(fetch, { onError });

    await vi.waitFor(() => expect(ids()).toEqual(["evt_1"]), { timeout: 3000 });
    expect(onError).toHaveBeenCalledOnce();
    expect(polls.slice(1, 3).map(({ cursor }) => cursor)).toEqual(["c1", "c1"]);
  });

  it("ends when the server takes the permission back", async () => {
    const onError = vi.fn();
    const { fetch, polls } = server([batch("c1"), refusal(-32024, "Forbidden")]);
    await watch(fetch, { onError });

    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ code: "mcp_event_subscription_ended" }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(polls).toHaveLength(2);
  });

  it("rejects when the server refuses the subscription at once", async () => {
    await expect(watch(server([refusal(-32602, "bad filter")]).fetch)).rejects.toThrow(
      /bad filter/,
    );
  });

  it("names the event and the arguments its schema marks in the headers", async () => {
    const inputSchema = {
      type: "object",
      properties: { region: { type: "string", "x-mcp-header": "Region" }, from: {} },
    };
    const { fetch, headers } = server([batch("c1")], ["poll"], inputSchema);
    await watch(fetch, { arguments: { region: "São Paulo", from: "a" } });

    expect(headers[0]?.get("mcp-name")).toBe("email.received");
    expect(headers[0]?.get("mcp-param-region")).toBe("=?base64?U8OjbyBQYXVsbw==?=");
  });

  it("refuses an event that offers neither mode", async () => {
    await expect(watch(server([], ["webhook"]).fetch)).rejects.toMatchObject({
      code: "mcp_event_delivery_unsupported",
    });
  });
});

describe("watching an MCP event by push", () => {
  it("is preferred, and delivers each event with its position", async () => {
    const cursors = { get: async () => undefined, set: vi.fn(async () => undefined) };
    const { fetch, streams, polls } = server([], ["poll", "push"]);
    const { got } = await watch(fetch, { cursors });
    streams[0]?.send("event", { ...event(1), cursor: "c1" });

    await vi.waitFor(() => expect(got).toEqual([event(1)]));
    await vi.waitFor(() => expect(cursors.set).toHaveBeenLastCalledWith(expect.anything(), "c1"));
    expect(polls).toEqual([]);
  });

  it("opens the stream again from the last position when it ends", async () => {
    const { fetch, streams } = server([], ["push"]);
    const { ids } = await watch(fetch);
    streams[0]?.send("event", { ...event(1), cursor: "c1" });
    await vi.waitFor(() => expect(ids()).toEqual(["evt_1"]));
    streams[0]?.end();

    await vi.waitFor(() => expect(streams).toHaveLength(2), { timeout: 3000 });
    expect(streams[1]?.params).toMatchObject({ cursor: "c1" });
  });

  it("opens the stream again when the heartbeats stop", async () => {
    const onError = vi.fn();
    const { fetch, streams } = server([], ["push"]);
    await watch(fetch, { onError });
    streams[0]?.send("heartbeat", { cursor: "c5" });

    await vi.waitFor(() => expect(streams).toHaveLength(2), { timeout: 3000 });
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: "mcp_event_stream_silent" }),
    );
    expect(streams[1]?.params).toMatchObject({ cursor: "c5" });
  });

  it("ends when the server says so", async () => {
    const onError = vi.fn();
    const { fetch, streams } = server([], ["push"]);
    await watch(fetch, { onError });
    streams[0]?.send("terminated", { error: { code: -32024, message: "Access revoked" } });

    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({
          code: "mcp_event_subscription_ended",
          message: expect.stringContaining("Access revoked"),
        }),
      ),
    );
  });

  it("works over stdio, and tells the server when the watch closes", async () => {
    const script = `
      const write = (message) => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
      const _meta = {};
      require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method, params } = JSON.parse(line);
        const notify = (name, more) => write({ method: "notifications/events/" + name, params: { ...more, _meta } });
        const answers = {
          "server/discover": ${JSON.stringify(FIXED["server/discover"])},
          "events/list": { events: [{ name: "email.received", delivery: ["push"] }, { name: "cancelled", delivery: ["poll"] }] },
          "events/poll": { events: _meta.cancelled ? [${JSON.stringify({ ...event(9), name: "cancelled" })}] : [], cursor: null, nextPollMs: 1 },
        };
        if (method === "notifications/cancelled") _meta.cancelled = true;
        if (method === "events/stream") {
          _meta["io.modelcontextprotocol/subscriptionId"] = id;
          notify("active", { cursor: null, heartbeatMs: 30000 });
          notify("event", ${JSON.stringify(event(1))});
        } else if (id !== undefined) write({ id, result: { resultType: "complete", ...answers[method] } });
      });`;
    const subscriber = createMcpEventSubscriber({
      server: { type: "stdio", command: "node", args: ["-e", script] },
    });
    cleanups.push(() => subscriber.close());
    const got: string[] = [];
    const onEvent = ({ eventId }: McpEventOccurrence) => void got.push(eventId);
    const pushed = await subscriber.watch({ event: "email.received", onEvent });
    await vi.waitFor(() => expect(got).toEqual(["evt_1"]));
    await pushed.close();
    await subscriber.watch({ event: "cancelled", minPollMs: 1, onEvent });

    await vi.waitFor(() => expect(got).toEqual(["evt_1", "evt_9"]));
  });

  it("keeps two streams of one connection apart", async () => {
    const { fetch, streams } = server([], ["push"]);
    const subscriber = createMcpEventSubscriber({
      server: { type: "http", url: "http://mcp.test/mcp" },
      fetch,
    });
    cleanups.push(() => subscriber.close());
    const got: string[] = [];
    for (const from of ["a", "b"]) {
      await subscriber.watch({
        event: "email.received",
        arguments: { from },
        onEvent: ({ eventId }) => void got.push(`${from}:${eventId}`),
      });
    }
    streams[1]?.send("event", { ...event(1), cursor: "c1" });

    await vi.waitFor(() => expect(got).toEqual(["b:evt_1"]));
  });
});
