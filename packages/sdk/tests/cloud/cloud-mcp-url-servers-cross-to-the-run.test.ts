import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ConfigurationError } from "../../src/errors.js";
import { Agent } from "../../src/index.js";
import { useTempCwd } from "../helpers/temp-workspace.js";

useTempCwd();

/*
 * A URL server with no `type` is Streamable HTTP, the documented default, and crosses to the cloud
 * run like an explicit `type: "http"` one. The cloud contract has no SSE transport, so an SSE server
 * is refused at creation instead of disappearing from the payload.
 */

let server: Server;
let requests = 0;

beforeEach(async () => {
  requests = 0;
  server = createServer((req, res) => {
    requests += 1;
    req.resume();
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"agentId":"bc-test"}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("LOOPZERO_API_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

it("sends a URL server with no type as an http server", async () => {
  const agent = await Agent.create({
    apiKey: "x".repeat(20),
    cloud: {},
    mcpServers: {
      implicit: { url: "https://example.org/a" },
      explicit: { type: "http", url: "https://example.org/b" },
    },
  });

  const payload = (agent as unknown as { cloudPayload: { mcpServers?: unknown } }).cloudPayload;
  await agent.dispose();

  expect(payload.mcpServers).toEqual({
    implicit: { type: "http", url: "https://example.org/a" },
    explicit: { type: "http", url: "https://example.org/b" },
  });
});

it("refuses an SSE server on a cloud agent with a typed error", async () => {
  const creating = Agent.create({
    apiKey: "x".repeat(20),
    cloud: {},
    mcpServers: { legacy: { type: "sse", url: "https://example.org/c" } },
  });

  await expect(creating).rejects.toBeInstanceOf(ConfigurationError);
  await expect(
    Agent.create({
      apiKey: "x".repeat(20),
      cloud: {},
      mcpServers: { legacy: { type: "sse", url: "https://example.org/c" } },
    }),
  ).rejects.toMatchObject({ code: "cloud_incompatible_mcp_transport" });
  expect(requests, "no agent may be created on the service for a refused config").toBe(0);
});
