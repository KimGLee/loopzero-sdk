import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { afterEach, expect, it, vi } from "vitest";

import { Agent } from "../src/agent.js";
import type { Plugin } from "../src/types/plugin.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();
afterEach(() => vi.unstubAllEnvs());

type Message = { role: string; content: unknown };

it("messages a plugin injects on session start reach the model with the turn", async () => {
  const requests: Message[][] = [];
  const server = createServer(async (req, res) => {
    requests.push(((await json(req)) as { messages: Message[] }).messages);
    const choices = [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }];
    res.setHeader("content-type", "text/event-stream");
    res.end(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv(
    "OPENROUTER_API_BASE_URL",
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  );
  const probe: Plugin = {
    name: "probe",
    version: "1.0.0",
    kind: "general",
    register(ctx) {
      ctx.on("on_session_start", () => {
        ctx.injectMessage("INJECTED-SYSTEM", "system");
        ctx.injectMessage("INJECTED-USER", "user");
      });
    },
  };
  const agent = await Agent.create({
    apiKey: `sk-or-v1-${"a".repeat(64)}`,
    model: "openrouter/openai/gpt-4o-mini",
    plugins: [probe],
    local: { sandboxOptions: { enabled: false } },
  });
  try {
    await (await agent.send("ping")).wait();

    const text = (requests[0] ?? []).map(
      ({ role, content }) => `${role}:${JSON.stringify(content)}`,
    );
    expect(text.slice(-3).map((line) => line.split(":")[0])).toEqual(["system", "user", "user"]);
    expect(text.slice(-3).join(" ")).toMatch(/INJECTED-SYSTEM.*INJECTED-USER.*ping/);
  } finally {
    await agent.dispose();
    server.close();
  }
}, 30_000);
