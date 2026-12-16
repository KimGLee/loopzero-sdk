import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";

import { subscribe } from "../../src/subscription/loopzero-subscribe.js";

/*
 * What subscribe() does when the server refuses the SSE request. A 4xx answer is the caller's to fix
 * and asking again cannot change it; a 5xx may clear and is retried.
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

it("does not retry an HTTP 400 answer to an SSE subscribe", async () => {
  const baseUrl = await serve(400);

  const first = subscribe(
    "ticker",
    { symbol: 1 },
    { baseUrl, transport: "sse", retryDelayMs: () => 0 },
  );

  await expect(first.next()).rejects.toMatchObject({ code: "sse_http_error" });
  expect(received).toHaveLength(1);
});

it("still retries an HTTP 503 answer to an SSE subscribe", async () => {
  const baseUrl = await serve(503);

  const first = subscribe(
    "ticker",
    {},
    {
      baseUrl,
      transport: "sse",
      retryDelayMs: () => 0,
      maxReconnectAttempts: 2,
    },
  );

  await expect(first.next()).rejects.toMatchObject({ code: "sse_http_error" });
  expect(received).toHaveLength(3);
});
