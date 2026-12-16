import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";

import { subscribe } from "../../src/subscription/loopzero-subscribe.js";

/*
 * Caller headers need a transport that can send them. The WebSocket constructor cannot, so auto mode
 * picks SSE when headers are set, and an explicit ws transport with headers is refused.
 */

let server: Server | undefined;
const received: IncomingMessage[] = [];

afterEach(async () => {
  received.length = 0;
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

async function serve(status: number): Promise<string> {
  server = createServer((req, res) => {
    received.push(req);
    req.resume();
    res.writeHead(status).end();
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

it("sends caller headers over SSE when the transport is auto", async () => {
  const baseUrl = await serve(401);

  const first = subscribe(
    "events",
    {},
    {
      baseUrl,
      headers: { Authorization: "Bearer test" },
      maxReconnectAttempts: 0,
      WebSocket: globalThis.WebSocket,
    },
  );

  await expect(first.next()).rejects.toMatchObject({ code: "sse_http_error" });
  expect(received.map((req) => [req.headers.accept, req.headers.authorization])).toEqual([
    ["text/event-stream", "Bearer test"],
  ]);
});

it("refuses caller headers on an explicit ws transport, before connecting", async () => {
  const baseUrl = await serve(401);

  const first = subscribe(
    "events",
    {},
    {
      baseUrl,
      transport: "ws",
      headers: { Authorization: "Bearer test" },
      maxReconnectAttempts: 0,
    },
  );

  await expect(first.next()).rejects.toMatchObject({ code: "ws_headers_unsupported" });
  expect(received).toHaveLength(0);
});
