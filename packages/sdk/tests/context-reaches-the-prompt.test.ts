import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agent } from "../src/agent.js";
import { startFakeModelServer } from "../src/testing/index.js";
import type { AgentOptions } from "../src/types/agent.js";
import { createTempWorkspace, type TempWorkspace } from "./helpers/temp-workspace.js";

/* What the model is sent, read from the request, for each way of putting a file in the context. */

let workspace: TempWorkspace;

beforeEach(async () => {
  workspace = await createTempWorkspace();
});

afterEach(() => workspace.cleanup());

async function promptOf(options: Partial<AgentOptions>): Promise<string> {
  const server = await startFakeModelServer();
  const agent = await Agent.create({
    apiKey: "local",
    model: server.model,
    context: {},
    ...options,
    local: { cwd: workspace.cwd, settingSources: ["project"], ...options.local },
  });
  try {
    await (await agent.send("hi")).wait();
    return JSON.stringify(server.requests[0]?.messages);
  } finally {
    await agent.dispose();
    await server.close();
  }
}

describe("project context in the model request", () => {
  it.each([
    ["agents", "AGENTS.md"],
    ["gemini", "GEMINI.md"],
    ["claude-code", "CLAUDE.md"],
  ] as const)("a grant for %s loads %s and no other file", async (kind, file) => {
    for (const name of ["AGENTS.md", "GEMINI.md", "CLAUDE.md"]) {
      await workspace.writeText(name, `rules from ${name}`);
    }

    const prompt = await promptOf({ local: { compatSources: [kind] } });

    const loaded = [...prompt.matchAll(/rules from (\w+\.md)/g)].map((match) => match[1]);
    expect(loaded).toEqual([file]);
  });

  it("keeps the start and the end of a file over the per-file cap", async () => {
    await workspace.writeText("LOOPZERO.md", `FIRST RULE ${"x".repeat(40_000)} LAST RULE`);

    const prompt = await promptOf({});

    expect(prompt).toContain("FIRST RULE");
    expect(prompt).toContain("LAST RULE");
    expect(prompt).toContain("[truncated by loopzero]");
  });

  it("keeps the line breaks of a referenced file", async () => {
    await workspace.writeText("docs/notes.md", "Run the tests.\nThen ship.");
    await workspace.writeText(
      ".loopzero/context/notes.md",
      "---\nname: notes\npath: docs/notes.md\n---\n",
    );

    expect(await promptOf({})).toContain("Run the tests.\\nThen ship.");
  });

  it("holds maxTokens for the text, not for the number of files", async () => {
    await workspace.writeText("LOOPZERO.md", "word ".repeat(4_000));

    const prompt = await promptOf({ context: { maxTokens: 100 } });

    expect(prompt.match(/word/g)?.length).toBeGreaterThan(50);
    expect(prompt.match(/word/g)?.length).toBeLessThan(100);
  });
});
