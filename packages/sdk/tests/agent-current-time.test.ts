/** `SendOptions.currentTime` puts the current time in the prompt, outside the cached system block. */
import { createServer, type Server } from "node:http";

import { afterEach, describe, expect, it } from "vitest";
import { Agent, ConfigurationError } from "../src/index.js";
import { messageDelta, sseFrame } from "./helpers/anthropic-sse.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

interface SystemBlock {
  type: "text";
  text: string;
  cache_control?: unknown;
}

/** An Anthropic stand-in that answers "ok" and keeps the `system` of every request. */
function startRecordingStub(): Promise<{ server: Server; url: string; systems: unknown[] }> {
  const systems: unknown[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      systems.push((JSON.parse(body) as { system?: unknown }).system);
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
      resolve({ server, url: `http://127.0.0.1:${address.port}`, systems });
    });
  });
}

const NOW = new Date("2026-12-14T09:41:37Z");

describe("SendOptions.currentTime", () => {
  let server: Server | undefined;
  afterEach(async () => {
    if (server !== undefined) await new Promise<void>((r) => server?.close(() => r()));
    server = undefined;
    delete process.env.ANTHROPIC_API_BASE_URL;
  });

  async function systemOf(options: Parameters<typeof Agent.create>[0]): Promise<SystemBlock[]> {
    const stub = await startRecordingStub();
    server = stub.server;
    process.env.ANTHROPIC_API_BASE_URL = stub.url;
    const agent = await Agent.create({
      apiKey: "sk-ant-stub",
      model: { id: "claude-sonnet-4-6" },
      systemPrompt: "You are terse.",
      ...options,
    });
    const run = await agent.send("hello");
    await run.wait();
    return stub.systems[0] as SystemBlock[];
  }

  it("agent prompt carries the current time at the configured precision", async () => {
    const system = await systemOf({
      sendDefaults: { currentTime: { precision: "minute", now: () => NOW } },
    });
    expect(system.map((block) => block.text)).toContain(
      "<current-time>\nMonday 2026-12-14 09:41 UTC\n</current-time>",
    );
  });

  it("truncates the time to the hour in each configured time zone", async () => {
    const system = await systemOf({
      sendDefaults: {
        currentTime: { precision: "hour", timeZones: ["America/Sao_Paulo"], now: () => NOW },
      },
    });
    expect(system.map((block) => block.text)).toContain(
      "<current-time>\nMonday 2026-12-14 06:00 America/Sao_Paulo\n</current-time>",
    );
  });

  it("gives only the date at day precision", async () => {
    const system = await systemOf({
      sendDefaults: { currentTime: { precision: "day", now: () => NOW } },
    });
    expect(system.map((block) => block.text)).toContain(
      "<current-time>\nMonday 2026-12-14 UTC\n</current-time>",
    );
  });

  it("keeps the time out of the cached system block", async () => {
    const system = await systemOf({ sendDefaults: { currentTime: { now: () => NOW } } });
    const timeBlock = system.find((block) => block.text.startsWith("<current-time>"));
    expect(timeBlock).toBeDefined();
    expect(timeBlock?.cache_control).toBeUndefined();
    expect(system[0]).toMatchObject({
      text: "You are terse.",
      cache_control: { type: "ephemeral" },
    });
  });

  it("sends the same system prompt as before when the option is absent", async () => {
    const system = await systemOf({});
    expect(system.map((block) => block.text)).toEqual(["You are terse."]);
  });

  it("refuses an unknown time zone at Agent.create", async () => {
    await expect(
      Agent.create({
        apiKey: "sk-ant-stub",
        model: { id: "claude-sonnet-4-6" },
        sendDefaults: { currentTime: { timeZones: ["Mars/Olympus"] } },
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ConfigurationError &&
        error.code === "invalid_current_time" &&
        error.message.includes("Mars/Olympus"),
    );
  });
});
