import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";

import { Agent } from "../src/index.js";
import { startScriptedModelServer } from "../src/testing/index.js";
import { startLocalHttpServer } from "./helpers/local-http-server.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

it.each([
  "resolves",
  "rejects",
])("waits for both text callbacks in order when the first %s", async (outcome) => {
  const server = await startLocalHttpServer((_request, response) => {
    const frames = ["A", "B"].map((content) =>
      JSON.stringify({ choices: [{ delta: { content } }] }),
    );
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end([...frames, "[DONE]"].map((frame) => `data: ${frame}\n\n`).join(""));
  });
  onTestFinished(() => server.close());
  vi.stubEnv("OPENROUTER_API_BASE_URL", server.url);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const order: string[] = [];

  const agent = await Agent.create({
    apiKey: "local-stub-for-testing",
    model: { id: "deepseek/deepseek-r1-0528" },
    providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
  });
  onTestFinished(() => agent.dispose());

  const run = await agent.send("hi", {
    async onDelta({ update }) {
      if (update.type !== "text-delta") return;
      order.push(`start ${update.text}`);
      await setImmediate();
      order.push(`end ${update.text}`);
      if (outcome === "rejects" && update.text === "A") throw new Error("listener failed");
    },
  });
  order.push((await run.wait()).status);

  expect(order).toEqual(["start A", "end A", "start B", "end B", "finished"]);
});

it.each([
  "continue",
  "abort",
])("settles concurrent tool notifications in order (%s)", async (action) => {
  const names = ["first", "second"];
  const server = await startScriptedModelServer({
    steps: [{ toolCalls: names.map((name) => ({ name, input: {} })) }, { text: "done" }],
  });
  onTestFinished(() => server.close());
  const controller = new AbortController();
  const order: string[] = [];
  const started: string[] = [];

  const agent = await Agent.create({
    apiKey: "local",
    model: server.model,
    tools: names.map((name) => ({
      name,
      description: name,
      inputSchema: { type: "object", properties: {} },
      handler: () => {
        started.push(name);
        return "done";
      },
    })),
  });
  onTestFinished(() => agent.dispose());

  const run = await agent.send("go", {
    signal: controller.signal,
    async onDelta({ update }) {
      if (update.type !== "tool-call-started") return;
      order.push("start");
      await setImmediate();
      if (action === "abort") controller.abort();
      order.push("end");
    },
  });
  await run.wait();

  expect(started.sort()).toEqual(action === "abort" ? [] : names);
  expect(order).toEqual(action === "abort" ? ["start", "end"] : ["start", "end", "start", "end"]);
});
