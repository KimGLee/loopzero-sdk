import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";

import { Agent } from "../src/index.js";
import { startLocalHttpServer } from "./helpers/local-http-server.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

it.each([
  "resolves",
  "rejects",
])("finishes text callbacks in order before wait() resolves when the first callback %s", async (outcome) => {
  const server = await startLocalHttpServer((_request, response) => {
    const frames = ["A", "B"].map((content) =>
      JSON.stringify({ choices: [{ delta: { content } }] }),
    );
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end([...frames, "[DONE]"].map((frame) => `data: ${frame}\n\n`).join(""));
  });
  vi.stubEnv("OPENROUTER_API_BASE_URL", server.url);
  const order: string[] = [];

  try {
    const agent = await Agent.create({
      apiKey: "local-stub-for-testing",
      model: { id: "deepseek/deepseek-r1-0528" },
      providers: { routes: [{ capability: "chat", provider: "openrouter" }] },
    });
    try {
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
    } finally {
      await agent.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await server.close();
  }
});
