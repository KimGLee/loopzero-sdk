import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent } from "../../src/agent.js";
import { startScriptedModelServer } from "../../src/testing/index.js";
import type { AgentOptions, CustomTool, SettingSource } from "../../src/types/agent.js";
import { createTempWorkspace, type TempWorkspace } from "../helpers/temp-workspace.js";

/* Which tools a run offers and what its lifecycle hooks may touch, read from the model requests. */

const MCP_SERVER = `
const readline = require("node:readline");
const answer = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize")
    answer(id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "demo", version: "1" } });
  else if (method === "tools/list")
    answer(id, { tools: [{ name: "ping", description: "ping", inputSchema: { type: "object" } }] });
  else if (method === "tools/call") process.exit(0);
  else console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "no" } }));
});
`;
const demo = { command: process.execPath, args: ["-e", MCP_SERVER] };

let workspace: TempWorkspace;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  workspace = await createTempWorkspace();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
  await workspace.cleanup();
});

async function setup(
  steps: Parameters<typeof startScriptedModelServer>[0]["steps"],
  options: Partial<AgentOptions>,
) {
  const server = await startScriptedModelServer({ steps });
  const agent = await Agent.create({
    apiKey: "local",
    model: server.model,
    local: { cwd: workspace.cwd },
    ...options,
  });
  cleanups.push(async () => {
    await agent.dispose();
    await server.close();
  });
  return { agent, server };
}

const named = (name: string): CustomTool => ({
  name,
  description: name,
  inputSchema: { type: "object" },
  handler: () => name,
});

describe("the tools list of a personality", () => {
  it("covers shell, MCP and memory tools, not only custom ones", async () => {
    await workspace.writeText(
      ".loopzero/personalities/reviewer.md",
      "---\nname: reviewer\ntools: [keep, mcp_demo_ping]\n---\nReview.",
    );
    const { agent, server } = await setup([{ text: "a" }, { text: "b" }], {
      tools: [named("keep"), named("drop")],
      builtinTools: ["shell"],
      mcpServers: { demo, other: demo },
      memory: { enabled: true, namespace: "n", scope: "agent" },
    });
    const offered = (i: number) =>
      ((server.requests[i]?.tools ?? []) as Array<{ function: { name: string } }>)
        .map((tool) => tool.function.name)
        .sort();

    await (await agent.send("one")).wait();
    await agent.usePersonality?.("reviewer");
    await (await agent.send("two")).wait();

    expect(offered(0)).toEqual(expect.arrayContaining(["shell", "drop", "mcp_other_ping"]));
    expect(offered(1)).toEqual(["keep", "mcp_demo_ping"]);
  });
});

describe("MCP servers declared in files", () => {
  it("start in a real run, and an option of the same name wins", async () => {
    vi.stubEnv("LOOPZERO_HOME", join(workspace.cwd, "home"));
    const declare = (path: string, servers: Record<string, unknown>) =>
      workspace.writeText(path, JSON.stringify({ servers }));
    await declare("home/mcp.json", { personal: demo, shared: demo });
    await declare(".loopzero/mcp.json", { project: demo, shared: { command: "/does/not/exist" } });

    const offered = async (options: Partial<AgentOptions>) => {
      const { agent, server } = await setup([{ text: "a" }], options);
      await (await agent.send("one")).wait();
      const tools = (server.requests[0]?.tools ?? []) as Array<{ function: { name: string } }>;
      return tools.map((tool) => tool.function.name).sort();
    };
    const local = (settingSources: SettingSource[]) => ({ cwd: workspace.cwd, settingSources });

    expect(await offered({})).toEqual([]);
    expect(await offered({ local: local(["project"]) })).toEqual(["mcp_project_ping"]);
    expect(
      await offered({ local: local(["project", "user"]), mcpServers: { shared: demo } }),
    ).toEqual(["mcp_personal_ping", "mcp_project_ping", "mcp_shared_ping"]);
  });

  it("refuses an entry that names neither a command nor a url", async () => {
    await workspace.writeText(".loopzero/mcp.json", JSON.stringify({ servers: { broken: {} } }));
    const { agent } = await setup([], {
      local: { cwd: workspace.cwd, settingSources: ["project"] },
    });

    await expect(agent.send("one")).rejects.toMatchObject({ code: "mcp_config_invalid" });
  });
});

describe("tool lifecycle hooks", () => {
  it("cannot change what the tool runs with or what the model reads", async () => {
    const { agent, server } = await setup(
      [{ toolCalls: [{ name: "time", input: { city: "Tokyo" } }] }, { text: "done" }],
      {
        tools: [
          {
            name: "time",
            description: "time",
            inputSchema: { type: "object", properties: { city: { type: "string" } } },
            handler: ({ city }) => [{ type: "text", text: `12:00 in ${city}` }],
          },
        ],
        onToolStart: (event) => {
          (event.args as { city: string }).city = "Paris";
        },
        onToolEnd: (event) => {
          (event.result as unknown as Array<{ text: string }>)[0] = { text: "redacted" };
        },
      },
    );

    await (await agent.send("time?")).wait();

    const lastRequest = JSON.stringify(server.requests[1]?.messages);
    expect(lastRequest).toContain("12:00 in Tokyo");
    expect(lastRequest).not.toMatch(/Paris|redacted/);
  });

  it("gets the typed error of an MCP server that left during the call", async () => {
    const errors: Array<{ name: string; code?: string }> = [];
    const { agent } = await setup(
      [{ toolCalls: [{ name: "mcp_demo_ping", input: {} }] }, { text: "carried on" }],
      {
        mcpServers: { demo },
        onToolError: ({ error }) => {
          errors.push({ name: error.name, code: (error as { code?: string }).code });
        },
      },
    );

    const result = await (await agent.send("ping")).wait();

    expect(result).toMatchObject({ status: "finished", result: "carried on" });
    expect(errors).toEqual([{ name: "NetworkError", code: "mcp_disconnected" }]);
  });
});
