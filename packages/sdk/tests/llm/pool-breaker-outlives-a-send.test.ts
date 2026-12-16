import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { Agent } from "../../src/agent.js";
import { createTempWorkspace } from "../helpers/temp-workspace.js";

it("stops calling a provider that is down, across sends, and only for that endpoint", async () => {
  const workspace = await createTempWorkspace();
  onTestFinished(() => workspace.cleanup());
  const start = async () => {
    const seen = { requests: 0, url: "" };
    const server = createServer((_request, response) => {
      seen.requests += 1;
      response.writeHead(503).end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void server.close());
    seen.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return seen;
  };
  const down = await start();
  const other = await start();
  const send = async (url: string) => {
    const agent = await Agent.create({
      model: { id: "openai/gpt-4o-mini", url },
      providers: {
        routes: [],
        apiKeys: { openai: [`sk-${"a".repeat(40)}`, `sk-${"b".repeat(40)}`] },
      },
      local: { cwd: workspace.cwd },
    });
    const result = await (await agent.send("hi")).wait();
    await agent.dispose();
    return result.error?.code;
  };

  expect(await send(down.url)).toBe("server_error");
  const afterFirst = down.requests;
  expect(afterFirst).toBeGreaterThan(0);

  expect(await send(down.url)).toBe("circuit_open");
  expect(down.requests).toBe(afterFirst);

  expect(await send(other.url)).toBe("server_error");
  expect(other.requests).toBeGreaterThan(0);
}, 60_000);
