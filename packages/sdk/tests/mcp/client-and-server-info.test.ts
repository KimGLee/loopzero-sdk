/** The names the MCP client and server exchange in `initialize`. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import packageJson from "../../package.json" with { type: "json" };
import { connectMcpServer, type McpConnection } from "../../src/mcp.js";

// Writes the `initialize` params it received to argv[2] and answers with a fixed serverInfo.
const SERVER = `
const { writeFileSync } = require("node:fs");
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
    if (m.method === "initialize") {
      writeFileSync(process.argv[2], JSON.stringify(m.params));
      result = {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-files", version: "9.9.9", title: "Fake files" },
      };
    }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
  }
});
`;

let dir: string;
let connection: McpConnection | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mcp-client-info-"));
  writeFileSync(join(dir, "server.cjs"), SERVER);
});
afterEach(async () => {
  await connection?.close();
  connection = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function sentClientInfo(): unknown {
  return (JSON.parse(readFileSync(join(dir, "init.json"), "utf8")) as { clientInfo: unknown })
    .clientInfo;
}

const serverArgs = (): string[] => [join(dir, "server.cjs"), join(dir, "init.json")];

describe("MCP initialize names", () => {
  it("mcp client sends the configured client name on initialize", async () => {
    connection = await connectMcpServer("files", {
      command: process.execPath,
      args: serverArgs(),
      clientInfo: { name: "loopcode", version: "0.29.0" },
    });
    expect(sentClientInfo()).toEqual({ name: "loopcode", version: "0.29.0" });
  });

  it("sends the SDK name and version when no client name is configured", async () => {
    connection = await connectMcpServer("files", {
      command: process.execPath,
      args: serverArgs(),
    });
    expect(sentClientInfo()).toEqual({ name: "loopzero-sdk", version: packageJson.version });
  });

  it("exposes the name and version the server answered", async () => {
    connection = await connectMcpServer("files", {
      command: process.execPath,
      args: serverArgs(),
    });
    expect(connection.serverInfo).toEqual({
      name: "fake-files",
      version: "9.9.9",
      title: "Fake files",
    });
  });
});
