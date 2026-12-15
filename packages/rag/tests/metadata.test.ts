import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chunk, extractMetadata, modelExtractor } from "../src/index.js";

const words = ({ text }: { text: string }) => ({ words: text.split(" ").length });

describe("extractMetadata", () => {
  it("adds what every extractor found, the later one winning", async () => {
    const chunks = [{ text: "one two", metadata: { page: 3, words: 0 } }, { text: "one" }];

    const described = await extractMetadata(chunks, [words, async () => ({ lang: "en" })]);

    expect(described).toEqual([
      { text: "one two", metadata: { page: 3, words: 2, lang: "en" } },
      { text: "one", metadata: { words: 1, lang: "en" } },
    ]);
  });

  it("reads no more chunks at once than it was told", async () => {
    let running = 0;
    let most = 0;
    const slow = async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
      return {};
    };

    await extractMetadata(chunk("word ".repeat(40), { maxChars: 10 }), [slow], { concurrency: 2 });

    expect(most).toBe(2);
  });

  it("stops at the first failure", async () => {
    const read: string[] = [];
    const failing = ({ text }: { text: string }) => {
      read.push(text);
      throw new Error("no answer");
    };
    const chunks = [{ text: "a" }, { text: "b" }, { text: "c" }];

    await expect(extractMetadata(chunks, [failing], { concurrency: 1 })).rejects.toThrow(
      "no answer",
    );
    expect(read).toEqual(["a"]);
  });
});

describe("modelExtractor", () => {
  let server: Server;
  let dir: string;
  const requests: { messages: unknown; tools: { name: string; input_schema: unknown }[] }[] = [];

  beforeEach(async () => {
    requests.length = 0;
    dir = await mkdtemp(join(tmpdir(), "rag-metadata-"));
    server = createServer(async (request, response) => {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      requests.push(JSON.parse(Buffer.concat(parts).toString()));
      const send = (type: string, data: object) =>
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      response.setHeader("content-type", "text/event-stream");
      send("message_start", {});
      const block = { type: "tool_use", id: "call-1", name: "output", input: {} };
      send("content_block_start", { index: 0, content_block: block });
      const json = JSON.stringify({ topic: "plumbing" });
      send("content_block_delta", {
        index: 0,
        delta: { type: "input_json_delta", partial_json: json },
      });
      send("content_block_stop", { index: 0 });
      const usage = { input_tokens: 5, output_tokens: 1 };
      send("message_delta", { delta: { stop_reason: "tool_use" }, usage });
      send("message_stop", {});
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    process.env.ANTHROPIC_API_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    delete process.env.ANTHROPIC_API_BASE_URL;
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  it("asks the model for the fields and keeps its answers", async () => {
    const describeChunk = modelExtractor({
      apiKey: "sk-ant-stub",
      model: "claude-haiku-5-5",
      local: { cwd: dir },
      fields: { topic: "What it is about, in one word." },
    });

    const [described] = await extractMetadata([{ text: "The boiler leaks." }], [describeChunk]);

    expect(described?.metadata).toEqual({ topic: "plumbing" });
    expect(JSON.stringify(requests[0]?.messages)).toContain("The boiler leaks.");
    expect(requests[0]?.tools.map(({ name }) => name)).not.toContain("shell");
    const output = requests[0]?.tools.find(({ name }) => name === "output");
    expect(JSON.stringify(output?.input_schema)).toContain("What it is about, in one word.");
  });
});
