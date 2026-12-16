import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";

import { Agent } from "../src/index.js";
import type { RunEvent } from "../src/types/run-events.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

/*
 * A run on one provider key retries an HTTP 429 after a backoff. That retry is announced with a
 * rate_limit run event, as it is for a pool of keys: the number of keys does not change what the
 * caller is waiting on.
 */

useTempCwd();

let server: Server | undefined;

afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve));
  server = undefined;
});

it("emits rate_limit before retrying a 429 on a single provider key", async () => {
  let requests = 0;
  server = createServer((req, res) => {
    req.resume();
    requests += 1;
    if (requests === 1) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "slow down", type: "rate_limit_error" } }));
      return;
    }
    const choices = [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }];
    res.setHeader("Content-Type", "text/event-stream");
    res.end(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const agent = await Agent.create({ model: { id: "lmstudio/test", url }, local: {} });
  const events: RunEvent[] = [];

  const run = await agent.send("Hi", { onRunEvent: (event) => events.push(event) });
  const result = await run.wait();
  await agent.dispose();

  expect(result.status).toBe("finished");
  expect(requests).toBe(2);
  expect(events.filter((event) => event.type === "rate_limit")).toEqual([
    { type: "rate_limit", attempt: 1, retryAfterMs: expect.any(Number) },
  ]);
});
