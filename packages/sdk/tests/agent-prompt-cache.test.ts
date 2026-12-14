/** `SendOptions.promptCache` reaches the Anthropic request the agent sends. */
import { createServer, type Server } from "node:http";

import { afterEach, describe, expect, it } from "vitest";
import { Agent, ConfigurationError } from "../src/index.js";
import { messageDelta, sseFrame } from "./helpers/anthropic-sse.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

/** An Anthropic stand-in that answers "ok" and keeps the body of every request. */
function startRecordingStub(): Promise<{ server: Server; url: string; bodies: unknown[] }> {
  const bodies: unknown[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      bodies.push(JSON.parse(body));
      res.statusCode = 200;
      res.setHeader("content-type", "text/event-stream");
      res.write(sseFrame("message_start", "{}"));
      res.write(
        sseFrame(
          "content_block_delta",
          JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "ok" },
          }),
        ),
      );
      res.write(messageDelta("end_turn", { input_tokens: 5, output_tokens: 1 }));
      res.write(sseFrame("message_stop", "{}"));
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) throw new Error("bind failed");
      resolve({ server, url: `http://127.0.0.1:${address.port}`, bodies });
    });
  });
}

describe("SendOptions.promptCache", () => {
  let server: Server | undefined;
  afterEach(async () => {
    if (server !== undefined) await new Promise<void>((r) => server?.close(() => r()));
    server = undefined;
    delete process.env.ANTHROPIC_API_BASE_URL;
  });

  it("marks the user message with a 1h cache control when the agent asks for it", async () => {
    const stub = await startRecordingStub();
    server = stub.server;
    process.env.ANTHROPIC_API_BASE_URL = stub.url;
    const agent = await Agent.create({
      apiKey: "sk-ant-stub",
      model: { id: "claude-sonnet-4-6" },
      systemPrompt: "You are terse.",
      sendDefaults: { promptCache: { ttl: "1h" } },
    });

    await (await agent.send("hello")).wait();

    const body = stub.bodies[0] as { messages: Array<{ content: Array<Record<string, unknown>> }> };
    expect(body.messages.at(-1)?.content.at(-1)?.cache_control).toEqual({
      type: "ephemeral",
      ttl: "1h",
    });
  });

  it("refuses an unknown ttl at Agent.create", async () => {
    const creating = Agent.create({
      apiKey: "sk-ant-stub",
      model: { id: "claude-sonnet-4-6" },
      sendDefaults: { promptCache: { ttl: "24h" as "1h" } },
    });

    await expect(creating).rejects.toThrow(ConfigurationError);
    await expect(creating).rejects.toThrow(
      "SendOptions.promptCache.ttl must be one of 5m, 1h, got 24h",
    );
  });
});
