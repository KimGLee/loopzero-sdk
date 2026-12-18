/**
 * A pool of three keys, the first one rejected with HTTP 401 or 403.
 *
 * The rejected key goes on cooldown and the retry must use the key the strategy names next. Under
 * `round_robin` the pool picked that key once while marking the first one, and the client then
 * picked again, so the retry went to the third key and the second lost its turn.
 */
import type { ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";

import { Agent } from "../src/index.js";
import { type LocalHttpServer, startLocalHttpServer } from "./helpers/local-http-server.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

const KEYS = ["A", "B", "C"].map((name) => `sk-or-local-test-${name}`);

function completion(response: ServerResponse): void {
  const choices = [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }];
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`);
}

let server: LocalHttpServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("a key rejected before the stream starts", () => {
  const cases: [number, "round_robin" | "fill_first"][] = [
    [401, "round_robin"],
    [403, "round_robin"],
    [401, "fill_first"],
    [403, "fill_first"],
  ];

  it.each(cases)("HTTP %i under %s retries on the second key", async (status, strategy) => {
    const local = await startLocalHttpServer((_request, response) => {
      if (local.requests.length === 1) {
        response
          .writeHead(status, { "content-type": "application/json" })
          .end('{"error":{"message":"rejected"}}');
        return;
      }
      completion(response);
    });
    server = local;
    const agent = await Agent.create({
      local: {},
      model: { id: "openrouter/test", url: local.url },
      providers: {
        routes: [],
        apiKeys: { openrouter: KEYS },
        credentialPoolStrategy: { openrouter: strategy },
      },
    });
    try {
      const result = await (await agent.send("hi")).wait();
      expect(result.status).toBe("finished");
      expect(local.requests.map((request) => request.headers.authorization)).toEqual([
        `Bearer ${KEYS[0]}`,
        `Bearer ${KEYS[1]}`,
      ]);
    } finally {
      await agent.dispose();
    }
  });
});
