/** An Anthropic stand-in over HTTP that answers from a script and keeps each request body. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach } from "vitest";

const sseFrame = (event: string, data: object): string =>
  `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;

export interface RecordedBody {
  model: string;
  system?: unknown;
  messages: Array<{ role: string; content: Array<Record<string, unknown>> }>;
}

/** Starts one per test and points the SDK at it. `answer` gets each body; it says "ok" by default. */
export function startAnthropicStub(answer: (body: RecordedBody) => string = () => "ok"): {
  readonly bodies: RecordedBody[];
} {
  const bodies: RecordedBody[] = [];
  let server: Server;
  beforeEach(async () => {
    bodies.length = 0;
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString()) as RecordedBody;
      bodies.push(body);
      const delta = { type: "text_delta", text: answer(body) };
      response.setHeader("content-type", "text/event-stream");
      response.write(sseFrame("message_start", {}));
      response.write(sseFrame("content_block_delta", { index: 0, delta }));
      response.write(
        sseFrame("message_delta", {
          delta: { stop_reason: "end_turn" },
          usage: { input_tokens: 5, output_tokens: 1 },
        }),
      );
      response.end(sseFrame("message_stop", {}));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    process.env.ANTHROPIC_API_BASE_URL = `http://127.0.0.1:${port}`;
  });
  afterEach(async () => {
    delete process.env.ANTHROPIC_API_BASE_URL;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { bodies };
}
