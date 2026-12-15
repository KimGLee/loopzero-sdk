// An MCP server on the official package: `node modern-server.mjs [reject|serve]`. With `reject` it
// speaks only revision 2026-07-28; with `serve` it also answers the 2025 handshake.
import { acceptedContent, inputRequired, McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

export function probeServer() {
  const server = new McpServer(
    { name: "probe", version: "3.1.0" },
    { capabilities: { logging: {}, resources: { subscribe: true, listChanged: true } } },
  );
  const input = z.object({ a: z.number(), b: z.number() });
  server.registerTool("add", { description: "Adds", inputSchema: input }, async ({ a, b }) => ({
    content: [{ type: "text", text: String(a + b) }],
  }));
  server.registerTool("greet", { description: "Asks who to greet" }, async (ctx) => {
    const answer = acceptedContent(ctx.mcpReq.inputResponses, "who");
    if (answer !== undefined) return { content: [{ type: "text", text: `hello ${answer.who}` }] };
    const requestedSchema = {
      type: "object",
      properties: { who: { type: "string" } },
      required: ["who"],
    };
    const who = inputRequired.elicit({ message: "Who?", requestedSchema });
    return inputRequired({ inputRequests: { who } });
  });
  server.registerTool("work", { description: "Logs what it does" }, async (ctx) => {
    await ctx.mcpReq.log("debug", "a detail");
    await ctx.mcpReq.log("warning", "a problem");
    return { content: [{ type: "text", text: "done" }] };
  });
  server.registerResource("note", "note://1", {}, async (uri) => ({
    contents: [{ uri: uri.href, text: "remember" }],
  }));
  return server;
}

const [legacy] = process.argv.slice(2);
if (legacy !== undefined) serveStdio(probeServer, { legacy });
