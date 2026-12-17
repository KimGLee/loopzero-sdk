import { describe, expect, it, vi } from "vitest";
import { subscribe } from "../../src/subscription/loopzero-subscribe.js";

function socketOptions(
  connect: (socket: EventTarget) => void,
  respond?: (socket: EventTarget, attempt: number) => void,
) {
  const requests: unknown[] = [];
  const close = vi.fn();
  class Socket extends EventTarget {
    constructor() {
      super();
      queueMicrotask(() => connect(this));
    }
    send(data: string) {
      requests.push(JSON.parse(data));
      respond?.(this, requests.length);
    }
    close = close;
  }
  const fetch = vi.fn(async () => new Response("data: 101\n\nevent: end\ndata: null\n\n"));
  const opts = {
    baseUrl: "https://api.test",
    WebSocket: Socket as unknown as typeof WebSocket,
    fetch,
    maxReconnectAttempts: 0,
  };
  return { opts, requests, close };
}

function open(socket: EventTarget) {
  socket.dispatchEvent(new Event("open"));
}

function drop(socket: EventTarget) {
  socket.dispatchEvent(Object.assign(new Event("close"), { code: 1006 }));
}

describe("WebSocket subscriptions", () => {
  it("drains queued frames and resumes from the last id on an abnormal close without an error", async () => {
    const { opts, requests } = socketOptions(open, (socket, attempt) => {
      const frame = { type: "tracked", id: String(attempt), data: 99 + attempt };
      socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
      if (attempt === 1) drop(socket);
      else socket.dispatchEvent(Object.assign(new Event("close"), { code: 1000 }));
    });
    const stream = subscribe(
      "feed",
      {},
      { ...opts, maxReconnectAttempts: 1, retryDelayMs: () => 0 },
    );

    const values = [];
    for await (const value of stream) values.push(value);

    expect(values).toEqual([100, 101]);
    expect(requests).toEqual([
      { kind: "subscribe", name: "feed", input: {} },
      { kind: "subscribe", name: "feed", lastEventId: "1", input: { lastEventId: "1" } },
    ]);
    expect(opts.fetch).not.toHaveBeenCalled();
  });

  it("forwards the cursor to SSE if a reconnect cannot upgrade, even for primitive input", async () => {
    let attempts = 0;
    const { opts } = socketOptions(
      (socket) => (++attempts === 1 ? open(socket) : drop(socket)),
      (socket) => {
        const frame = { type: "tracked", id: "cursor-1", data: 100 };
        socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
        drop(socket);
      },
    );
    const cursors: (string | null)[] = [];
    const stream = subscribe("feed", "AAPL", {
      ...opts,
      maxReconnectAttempts: 1,
      retryDelayMs: () => 0,
      fetch: async (_url, init) => {
        cursors.push(new Headers(init?.headers).get("Last-Event-ID"));
        return opts.fetch();
      },
    });

    const values = [];
    for await (const value of stream) values.push(value);

    expect(values).toEqual([100, 101]);
    expect(cursors).toEqual(["cursor-1"]);
  });

  it.each([
    "close",
    "error",
  ])("falls back to SSE on %s before open even without retries", async (event) => {
    const { opts, requests, close } = socketOptions((socket) =>
      socket.dispatchEvent(new Event(event)),
    );

    const values = [];
    for await (const value of subscribe("feed", {}, opts)) values.push(value);

    expect(values).toEqual([101]);
    expect(requests).toEqual([]);
    expect(close).toHaveBeenCalledOnce();
    expect(opts.fetch).toHaveBeenCalledOnce();
  });

  it("keeps an explicit ws request on WebSocket when the upgrade fails", async () => {
    const { opts, close } = socketOptions((socket) => socket.dispatchEvent(new Event("error")));

    const next = subscribe("feed", {}, { ...opts, transport: "ws" }).next();

    await expect(next).rejects.toMatchObject({ code: "subscription_disconnected" });
    expect(close).toHaveBeenCalledOnce();
    expect(opts.fetch).not.toHaveBeenCalled();
  });

  it("does not switch transports after the socket opens", async () => {
    const { opts } = socketOptions(open, drop);

    const next = subscribe("feed", {}, opts).next();

    await expect(next).rejects.toMatchObject({ code: "subscription_disconnected" });
    expect(opts.fetch).not.toHaveBeenCalled();
  });

  it.each([true, false])("stops on abort during handshake (late open: %s)", async (lateOpen) => {
    const controller = new AbortController();
    const { opts, requests, close } = socketOptions((socket) => {
      controller.abort();
      if (lateOpen) open(socket);
    });

    const result = await subscribe("feed", {}, { ...opts, signal: controller.signal }).next();

    expect(result.done).toBe(true);
    expect(requests).toEqual([]);
    expect(close).toHaveBeenCalledOnce();
    expect(opts.fetch).not.toHaveBeenCalled();
  });

  it("closes on abort even while the consumer is processing a value", async () => {
    const controller = new AbortController();
    const { opts, close } = socketOptions(open, (socket) => {
      socket.dispatchEvent(new MessageEvent("message", { data: '{"type":"data","data":100}' }));
    });
    const stream = subscribe("feed", {}, { ...opts, signal: controller.signal });

    const first = await stream.next();
    controller.abort();

    expect(first.value).toBe(100);
    expect(close).toHaveBeenCalledOnce();
    expect((await stream.next()).done).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });

  it("ends quietly when cancelled during reconnect backoff", async () => {
    const controller = new AbortController();
    const { opts, requests } = socketOptions(open, (socket) =>
      socket.dispatchEvent(new Event("error")),
    );
    const retryDelayMs = vi.fn(() => {
      queueMicrotask(() => controller.abort());
      return 1000;
    });

    const result = await subscribe(
      "feed",
      {},
      {
        ...opts,
        signal: controller.signal,
        maxReconnectAttempts: 1,
        retryDelayMs,
      },
    ).next();

    expect(result.done).toBe(true);
    expect(retryDelayMs).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(1);
    expect(opts.fetch).not.toHaveBeenCalled();
  });
});
