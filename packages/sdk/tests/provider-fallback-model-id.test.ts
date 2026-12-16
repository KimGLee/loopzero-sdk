import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";

import { Agent } from "../src/agent.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();
afterEach(() => vi.unstubAllEnvs());

it("a fallback provider gets the model id its own API expects", async () => {
  const seen: string[] = [];
  const server = createServer(async (req, res) => {
    const { model } = (await json(req)) as { model: string };
    const provider = req.url?.split("/")[1] ?? "";
    seen.push(`${provider} ${model}`);
    if (provider === "openrouter") return void res.writeHead(503).end("unavailable");
    const choices = [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }];
    res.setHeader("content-type", "text/event-stream");
    res.end(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubEnv("OPENROUTER_API_BASE_URL", `${base}/openrouter`);
  vi.stubEnv("OPENAI_API_BASE_URL", `${base}/openai`);
  vi.stubEnv("OPENAI_API_KEY", `sk-${"o".repeat(40)}`);
  const agent = await Agent.create({
    apiKey: `sk-or-v1-${"a".repeat(64)}`,
    model: { id: "openai/gpt-4o-mini" },
    providers: { routes: [{ capability: "chat", provider: "openrouter" }], fallback: ["openai"] },
    local: { sandboxOptions: { enabled: false } },
  });
  try {
    const result = await (await agent.send("hi")).wait();

    expect(result.status).toBe("finished");
    expect(seen.at(0)).toBe("openrouter openai/gpt-4o-mini");
    expect(seen.at(-1)).toBe("openai gpt-4o-mini");
  } finally {
    await agent.dispose();
    server.close();
  }
}, 30_000);
