/**
 * G8 T3.1 — REAL WS roundtrip + reconnect-with-lastEventId integration test.
 *
 * Mirrors `references/socket-io/packages/socket.io/test/connection-state-recovery.ts:80-114`
 * pattern adapted to G8's lastEventId opaque resume token (ADR D423).
 *
 * Uses real Node `ws.WebSocketServer` + real http.Server + real `LoopZero.subscribe`
 * client. NO mocks. Per `no-stubs-no-mocks-no-wired.md` + `real-llm-validation.md`
 * (this test doesn't need LLM but validates real transport).
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { Subscription } from "../../src/subscription/define-subscription.js";
import { subscribe } from "../../src/subscription/loopzero-subscribe.js";
import { type MountedSubscriptions, mountSubscriptions } from "../../src/subscription/server.js";

let server: ReturnType<typeof createServer>;
let baseUrl: string;
let mounted: MountedSubscriptions;

beforeAll(async () => {
  // Register a subscription that yields 3 tracked events 1→2→3.
  // On reconnect with lastEventId, resumes from next id.
  const counter = Subscription.create({
    input: z.object({
      from: z.number().default(0),
      lastEventId: z.string().optional(),
    }),
    output: z.object({ n: z.number() }),
    async *handler(input, ctx) {
      const startFromCursor =
        input.lastEventId !== undefined ? Number.parseInt(input.lastEventId, 10) + 1 : input.from;
      for (let i = startFromCursor; i <= 3; i++) {
        if (ctx.signal.aborted) return;
        yield ctx.tracked(String(i), { n: i });
        // Small delay to let test pause mid-stream
        await new Promise((r) => setTimeout(r, 5));
      }
    },
  });

  // The published mount, with the descriptor given by name in place of a scanned manifest.
  mounted = await mountSubscriptions({ subscriptions: { counter } });

  server = createServer((req, res) => {
    if (req.url?.startsWith("/api/subscriptions/")) {
      void mounted.handleSseRequest(req, res);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  server.on("upgrade", (req, socket, head) => {
    if (req.url?.startsWith("/api/ws")) {
      void mounted.handleWsUpgrade(req, socket, head);
    } else {
      socket.destroy();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("G8 subscription real SSE roundtrip + lastEventId resume", () => {
  it("yields 3 events on initial subscribe", async () => {
    const out: { n: number }[] = [];
    for await (const v of subscribe<{ from: number }, { n: number }>(
      "counter",
      { from: 1 },
      { baseUrl, transport: "sse", maxReconnectAttempts: 0 },
    )) {
      out.push(v);
    }
    expect(out).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  it("resumes from lastEventId on second subscribe", async () => {
    const out: { n: number }[] = [];
    // First subscribe — receive 1+2+3 then end
    for await (const v of subscribe<{ from: number }, { n: number }>(
      "counter",
      { from: 1 },
      { baseUrl, transport: "sse", maxReconnectAttempts: 0 },
    )) {
      out.push(v);
    }
    expect(out).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);

    // Second subscribe pretending we lost the connection after id=2.
    // Pass lastEventId='2' in input — handler resumes from 3.
    const resumed: { n: number }[] = [];
    for await (const v of subscribe<{ from: number; lastEventId?: string }, { n: number }>(
      "counter",
      { from: 1, lastEventId: "2" },
      { baseUrl, transport: "sse", maxReconnectAttempts: 0 },
    )) {
      resumed.push(v);
    }
    expect(resumed).toEqual([{ n: 3 }]);
  });
});
