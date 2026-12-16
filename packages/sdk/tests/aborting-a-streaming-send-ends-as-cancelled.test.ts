import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { Agent } from "../src/index.js";

/*
 * A caller who aborts the signal it passed to send() while the model is streaming asked the run to
 * stop. The run ends as cancelled, the status an adapter such as ACP maps to a cancellation, not as
 * an error with no code.
 */

let cwd: string;
let server: Server;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "loopzero-abort-stream-"));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(cwd, { recursive: true, force: true });
});

it("ends a send whose signal is aborted mid-stream with status cancelled", async () => {
  const controller = new AbortController();
  server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('data: {"choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n');
    setImmediate(() => controller.abort());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const agent = await Agent.create({ model: { id: "lmstudio/test", url }, local: { cwd } });

  const run = await agent.send("Hi", { signal: controller.signal });
  const result = await run.wait();
  await agent.dispose();

  expect(result.status).toBe("cancelled");
});
