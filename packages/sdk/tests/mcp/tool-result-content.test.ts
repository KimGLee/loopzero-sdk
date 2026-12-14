/** An MCP tool result that is not only text reaches the model with its non-text parts. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgentLoop } from "../../src/internal/agent-loop/loop.js";
import type { LlmClient, LlmEvent, LlmFinish, LlmRequest } from "../../src/internal/llm/types.js";
import { createMcpClient, type McpClient } from "../../src/internal/mcp/client.js";
import { HooksExecutor } from "../../src/internal/runtime/hooks/hooks-executor.js";

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

// The server answers each tool with a fixed `content` array, keyed by tool name.
const SERVER = `
const results = {
  screenshot: [{ type: "image", data: ${JSON.stringify(PNG_BASE64)}, mimeType: "image/png" }],
  captioned: [
    { type: "text", text: "the page" },
    { type: "image", data: ${JSON.stringify(PNG_BASE64)}, mimeType: "image/png" },
  ],
  link: [{ type: "resource_link", uri: "file:///repo/report.pdf", name: "report.pdf", mimeType: "application/pdf" }],
  embedded: [{ type: "resource", resource: { uri: "file:///repo/notes.txt", mimeType: "text/plain", text: "remember the milk" } }],
  voice: [{ type: "audio", data: "UklGRg==", mimeType: "audio/wav" }],
  plain: [{ type: "text", text: "ran plain" }],
};
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    let result = {};
    if (m.method === "tools/list") result = { tools: Object.keys(results).map((name) => ({ name, description: name, inputSchema: { type: "object" } })) };
    if (m.method === "tools/call") result = { content: results[m.params.name] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
  }
});
`;

interface ToolResultPart {
  type: "tool_result";
  content: unknown;
  isError?: boolean;
}

let dir: string;
let clients: McpClient[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mcp-tool-result-content-"));
  writeFileSync(join(dir, "server.cjs"), SERVER);
});
afterEach(async () => {
  await Promise.all(clients.map((c) => c.close()));
  clients = [];
  rmSync(dir, { recursive: true, force: true });
});

/** The tool_result parts a request carries back to the model. */
function toolResultsOf(request: LlmRequest): ToolResultPart[] {
  const out: ToolResultPart[] = [];
  for (const m of request.messages) {
    if (typeof m.content === "string") continue;
    for (const p of m.content) if (p.type === "tool_result") out.push(p as ToolResultPart);
  }
  return out;
}

/** Runs one forced call to `mcp_fx_<tool>` and returns the tool_result part the model received. */
async function toolResultFor(tool: string): Promise<ToolResultPart> {
  const client = createMcpClient("fx", {
    command: process.execPath,
    args: [join(dir, "server.cjs")],
  });
  clients.push(client);
  await client.initialize();
  const seen: ToolResultPart[] = [];
  let round = 0;
  const llm: LlmClient = {
    name: "stub",
    // biome-ignore lint/correctness/useYield: stub model that answers without streaming events
    async *stream(request: LlmRequest): AsyncGenerator<LlmEvent, LlmFinish, void> {
      round += 1;
      if (round === 1) {
        return {
          stopReason: "tool_use",
          text: "",
          toolCalls: [{ type: "tool_use", id: "c1", name: `mcp_fx_${tool}`, input: {} }],
        };
      }
      seen.push(...toolResultsOf(request));
      return { stopReason: "end_turn", text: "done", toolCalls: [] };
    },
  };
  const hooks = new HooksExecutor(dir);
  await hooks.initialize(false);
  await runAgentLoop({
    agentId: "x",
    runId: "r",
    model: { id: "anthropic/claude-sonnet-4-5" },
    userMessage: "go",
    llm,
    mcp: new Map([["fx", client]]),
    hooks,
    shellCwd: dir,
    shellSandbox: false,
  } as never);
  const [first] = seen;
  if (first === undefined) throw new Error(`no tool_result reached the model for ${tool}`);
  return first;
}

describe("MCP tool result content", () => {
  it("keeps an image block for the model", async () => {
    const result = await toolResultFor("screenshot");
    expect(result.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_BASE64 } },
    ]);
  });

  it("keeps text and image in their order", async () => {
    const result = await toolResultFor("captioned");
    expect(result.content).toEqual([
      { type: "text", text: "the page" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_BASE64 } },
    ]);
  });

  it("describes a resource link as text naming its uri", async () => {
    const result = await toolResultFor("link");
    expect(JSON.stringify(result.content)).toContain("file:///repo/report.pdf");
  });

  it("passes the text of an embedded text resource", async () => {
    const result = await toolResultFor("embedded");
    expect(JSON.stringify(result.content)).toContain("remember the milk");
  });

  it("tells the model an audio part was returned and not forwarded", async () => {
    const result = await toolResultFor("voice");
    expect(JSON.stringify(result.content)).toContain("audio/wav");
  });

  it("keeps a text-only result as a plain string", async () => {
    const result = await toolResultFor("plain");
    expect(result.content).toBe("ran plain");
  });
});
