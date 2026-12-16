import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { Agent } from "../src/agent.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

type Body = { messages: { role: string }[]; tools?: { function: { name: string } }[] };
let requests: string[];
let close: () => void;

beforeEach(async () => {
  requests = [];
  const server = createServer(async (req, res) => {
    const { messages, tools } = (await json(req)) as Body;
    const last = messages.at(-1)?.role ?? "";
    const call = last === "user" && tools?.some((tool) => tool.function.name === "output");
    requests.push(call ? "output" : last);
    const delta = call
      ? {
          tool_calls: [
            {
              index: 0,
              id: "c1",
              type: "function",
              function: { name: "output", arguments: '{"n":7}' },
            },
          ],
        }
      : { content: "Seven" };
    const choices = [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }];
    res.setHeader("content-type", "text/event-stream");
    res.end(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv(
    "OPENROUTER_API_BASE_URL",
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  );
  close = () => server.close();
});
afterEach(() => {
  vi.unstubAllEnvs();
  close();
});

const options = {
  apiKey: `sk-or-v1-${"a".repeat(64)}`,
  model: "openrouter/openai/gpt-4o-mini",
  local: { sandboxOptions: { enabled: false } },
} as const;
const schema = z.object({ n: z.number() });

it("Agent.generateObject asks the model once", async () => {
  const { object } = await Agent.generateObject({
    ...options,
    prompt: "seven",
    schema,
    maxRetries: 0,
  });

  expect(object).toEqual({ n: 7 });
  expect(requests).toEqual(["output"]);
});

it("agent.generate asks for the text, then for the object", async () => {
  const agent = await Agent.create(options);
  try {
    const { object } = await agent.generate("seven", { output: schema, maxRetries: 0 });

    expect(object).toEqual({ n: 7 });
    expect(requests).toEqual(["user", "output"]);
  } finally {
    await agent.dispose();
  }
});
