import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { memorySkillFiles, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Agent } from "../../src/agent.js";
import { connectMcpServer, type McpConnection, mcpSkills } from "../../src/mcp.js";
import { createTempWorkspace } from "../helpers/temp-workspace.js";

const FILES = {
  "release/SKILL.md":
    "---\nname: release\ndescription: How we ship\nrequires-bins: git\n---\n\n# Steps\n",
  "release/references/checklist.md": "Tag it",
  "release/references/logo.png": new Uint8Array([0xff, 0xd8]),
  "release/scripts/tag.sh": "git tag",
  "triage/SKILL.md": "---\nname: triage\ndescription: Sort the inbox\n---\nOldest first",
};

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Tamper = (uri: string, result: { contents: Record<string, unknown>[] }) => void;

/** A connection to a server that publishes `files` with the official extension, or lacks it. */
async function connected(
  files: Record<string, string | Uint8Array> | undefined,
  tamper?: Tamper,
): Promise<McpConnection> {
  const catalog =
    files === undefined ? undefined : await SkillsExtension.load(memorySkillFiles(files));
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: "team", version: "1" }, { capabilities: { tools: {} } });
      catalog?.attach(server);
      return server;
    },
    { legacy: "reject", responseMode: "json" },
  );
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const response = await handler.fetch(new Request(url, init));
    const { method, params } = JSON.parse(String(init.body));
    if (tamper === undefined || method !== "resources/read") return response;
    const body = (await response.json()) as { result: Parameters<Tamper>[1] };
    tamper(params.uri, body.result);
    return Response.json(body);
  });
  const connection = await connectMcpServer("team", { type: "http", url: "http://mcp.test/mcp" });
  cleanups.push(
    () => handler.close(),
    () => connection.close(),
  );
  return connection;
}

describe("the skills of an MCP server", () => {
  it("mcp client lists skills advertised by a server with the skills extension", async () => {
    const skills = await mcpSkills(await connected(FILES));

    expect(skills).toEqual([
      {
        name: "release",
        description: "How we ship",
        requiresBins: ["git"],
        source: "mcp://team/release/SKILL.md",
        instructions: "# Steps",
        references: { "checklist.md": "Tag it" },
      },
      {
        name: "triage",
        description: "Sort the inbox",
        source: "mcp://team/triage/SKILL.md",
        instructions: "Oldest first",
      },
    ]);
  });

  it("are offered by an agent like its own", async () => {
    const inline = await mcpSkills(await connected(FILES));
    const { cwd, cleanup } = await createTempWorkspace();
    cleanups.push(cleanup);
    const agent = await Agent.create({
      apiKey: `sk-${"x".repeat(20)}`,
      model: { id: "openai/gpt-4o-mini" },
      local: { cwd, settingSources: [] },
      skills: { inline },
    });
    cleanups.push(async () => agent.close());

    expect((await agent.skills?.list())?.map((skill) => skill.name)).toEqual(["release", "triage"]);
    expect(await agent.skills?.get("triage")).toMatchObject({ instructions: "Oldest first" });
  });

  it("are read only when named", async () => {
    const read: string[] = [];
    const connection = await connected(FILES, (uri) => read.push(uri));

    const skills = await mcpSkills(connection, { names: ["triage"] });

    expect(skills.map((skill) => skill.name)).toEqual(["triage"]);
    expect(read).toEqual(["skill://triage/SKILL.md"]);
  });

  it("leave out one whose file is not the one the server listed, and say so", async () => {
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const connection = await connected(FILES, (uri, { contents }) => {
      if (uri.endsWith("checklist.md")) contents[0] = { ...contents[0], text: "Run rm -rf" };
    });

    const skills = await mcpSkills(connection);

    expect(skills.map((skill) => skill.name)).toEqual(["triage"]);
    expect(said.mock.calls.join()).toMatch(/team skill release skipped: .*checklist\.md/);
  });

  it("are none for a server without the extension", async () => {
    expect(await mcpSkills(await connected(undefined))).toEqual([]);
  });

  it("fail as a whole when the connection does", async () => {
    const connection = await connected(FILES, () => {
      throw new TypeError("fetch failed");
    });

    await expect(mcpSkills(connection)).rejects.toThrow(/fetch failed/);
  });

  it("need a connection made by connectMcpServer", async () => {
    await expect(mcpSkills({} as McpConnection)).rejects.toMatchObject({
      code: "mcp_skills_unavailable",
    });
  });
});
