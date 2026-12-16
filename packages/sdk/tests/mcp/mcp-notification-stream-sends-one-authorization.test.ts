import { afterEach, expect, it } from "vitest";

import { createMcpClient } from "../../src/internal/mcp/client.js";
import { _resetForTests, setTokens } from "../../src/internal/mcp/token-storage.js";
import type { McpAuthConfig } from "../../src/types/mcp.js";

/*
 * A configured Authorization header wins over the OAuth bearer. The requests honour that, and so must
 * the notification GET: one Authorization value, the configured one, never the two joined.
 */

const auth: McpAuthConfig = {
  CLIENT_ID: "cid",
  oauth: {
    authorizationEndpoint: "https://idp.test/authorize",
    tokenEndpoint: "https://idp.test/token",
    redirectMode: "manual",
  },
};

afterEach(() => _resetForTests());

it("sends only the configured Authorization on the notification GET when OAuth is also set", async () => {
  await setTokens("both", {
    accessToken: "OAUTH",
    expiresAt: Date.now() + 3_600_000,
    obtainedAt: 0,
  });
  const authorizations: Array<[string, string | null]> = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    authorizations.push([method, new Headers(init?.headers).get("authorization")]);
    if (method === "GET") {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(": ready\n\n"));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }
    const { id } = JSON.parse(String(init?.body)) as { id?: unknown };
    if (id === undefined) return new Response(null, { status: 202 });
    const result = { protocolVersion: "2025-06-18", capabilities: {} };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const client = createMcpClient(
    "both",
    { type: "http", url: "http://x.test", headers: { Authorization: "Bearer STATIC" }, auth },
    fetchImpl,
  );
  await client.initialize();

  const stop = await client.watchNotifications?.(() => {});
  stop?.();
  await client.close();

  const gets = authorizations.filter(([method]) => method === "GET");
  expect(gets).toEqual([["GET", "Bearer STATIC"]]);
  expect(authorizations.every(([, value]) => value === "Bearer STATIC")).toBe(true);
});
