/**
 * A local agent whose only credential is `LOOPZERO_API_KEY`.
 *
 * `AgentOptions.apiKey` falls back to that variable, and `Agent.create` accepted it. The send then
 * built the provider pool from `apiKey` alone, found no key for the provider and failed with
 * `build_inputs_failed` before any request. The variable must reach the provider as an explicit
 * `apiKey` does.
 */
import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent } from "../src/index.js";
import { API_KEY_ENV_VAR } from "../src/internal/env.js";
import { type LocalHttpServer, startLocalHttpServer } from "./helpers/local-http-server.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

const ENV_KEY = `sk-${"x".repeat(24)}`;
const CLEARED = [API_KEY_ENV_VAR, "OPENAI_API_KEY", "OPENAI_API_BASE_URL"];

function completion(response: ServerResponse): void {
  const choices = [{ index: 0, delta: { content: "pong" }, finish_reason: "stop" }];
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`);
}

describe("LOOPZERO_API_KEY as the only credential of a local agent", () => {
  let server: LocalHttpServer;
  const saved: Record<string, string | undefined> = {};

  beforeEach(async () => {
    server = await startLocalHttpServer((_request, response) => completion(response));
    for (const name of CLEARED) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
    process.env[API_KEY_ENV_VAR] = ENV_KEY;
  });

  afterEach(async () => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await server.close();
  });

  it.each([
    ["the environment", {}],
    ["an explicit apiKey", { apiKey: ENV_KEY }],
  ])("a send with the key from %s reaches the provider", async (_source, options) => {
    const agent = await Agent.create({
      local: {},
      model: { id: "openai/gpt-4o-mini", url: server.url },
      ...options,
    });
    try {
      const result = await (await agent.send("hi")).wait();
      expect(result.error).toBeUndefined();
      expect(result.status).toBe("finished");
      expect(result.result).toBe("pong");
      expect(server.requests.map((request) => request.headers.authorization)).toEqual([
        `Bearer ${ENV_KEY}`,
      ]);
    } finally {
      await agent.dispose();
    }
  });
});
