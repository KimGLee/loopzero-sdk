import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";

import { Agent } from "../src/agent.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();
afterEach(() => vi.unstubAllEnvs());

it("Agent.prompt's AgentRunError names the provider and its request id", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(401, { "content-type": "application/json", "x-request-id": "req-abc" });
    res.end(JSON.stringify({ error: { message: "bad key", code: 401 } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv(
    "OPENROUTER_API_BASE_URL",
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  );
  try {
    const error = await Agent.prompt("hi", {
      apiKey: `sk-or-v1-${"a".repeat(64)}`,
      model: "openrouter/openai/gpt-4o-mini",
      local: { sandboxOptions: { enabled: false } },
      throwOnError: true,
    }).catch((err: unknown) => err);

    expect(error).toMatchObject({
      name: "AgentRunError",
      provider: "openrouter",
      requestId: "req-abc",
      metadata: { provider: "openrouter", statusCode: 401 },
    });
    expect((error as { providerError?: unknown }).providerError).toBeDefined();
  } finally {
    server.close();
  }
}, 30_000);
