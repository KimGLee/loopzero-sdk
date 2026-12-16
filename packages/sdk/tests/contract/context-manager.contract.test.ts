import { afterEach, describe, expect, it } from "vitest";

import { Agent, type AgentOptions, type SDKAgent } from "../../src/index.js";
import contextGolden from "../golden/context/snapshot.local.json";
import { normalizeForGolden } from "../helpers/normalize.js";
import { createTempWorkspace, type TempWorkspace } from "../helpers/temp-workspace.js";

describe("engine context manager contract", () => {
  let workspace: TempWorkspace | undefined;

  afterEach(async () => {
    await workspace?.cleanup();
    workspace = undefined;
  });

  it("loads file-based project context, honors token budget, and excludes secrets", async () => {
    workspace = await createTempWorkspace("project-with-context");
    const options: ProposedAgentOptions = {
      apiKey: "loopzero_test_contract_key",
      model: { id: "google/gemini-2.0-flash-001" },
      local: { cwd: workspace.cwd, settingSources: ["project"] },
      context: {
        manager: "file",
        maxTokens: 1200,
      },
    };
    const agent = (await Agent.create(options)) as ProposedSDKAgent;

    const snapshot = await agent.context.snapshot();
    const run = await agent.send(
      "Answer using loaded project context: what kind of tests are used?",
    );
    const result = await run.wait();

    expect(normalizeForGolden(snapshot)).toEqual(contextGolden);
    expect(JSON.stringify(snapshot)).not.toContain("loopzero_should_not_leak");
    expect(JSON.stringify(snapshot)).not.toContain("sk-proj-context-secret");
    expect(result.result).toMatch(/contract tests/i);
  });

  it("reload refreshes context manager state without disposing the agent", async () => {
    workspace = await createTempWorkspace("project-with-context");
    const options: ProposedAgentOptions = {
      apiKey: "loopzero_test_contract_key",
      model: { id: "google/gemini-2.0-flash-001" },
      local: { cwd: workspace.cwd, settingSources: ["project"] },
      context: { manager: "file", maxTokens: 1200 },
    };
    const agent = (await Agent.create(options)) as ProposedSDKAgent;
    const before = await agent.context.snapshot();

    await workspace.writeText("docs/architecture.md", "# Architecture\n\nA much shorter file.");
    await agent.reload();
    const after = await agent.context.snapshot();

    expect(JSON.stringify(before)).not.toEqual(JSON.stringify(after));
  });

  it("reload and a send with contextPaths load nothing for an agent that never opted in", async () => {
    workspace = await createTempWorkspace("project-with-context");
    const agent = (await Agent.create({
      apiKey: "loopzero_test_contract_key",
      model: { id: "google/gemini-2.0-flash-001" },
      local: { cwd: workspace.cwd },
      context: {},
    })) as ProposedSDKAgent;
    const before = await agent.context.snapshot();

    await agent.reload();
    const afterReload = await agent.context.snapshot();
    await (await agent.send("hi", { contextPaths: ["docs/architecture.md"] })).wait();

    expect(before).toMatchObject({ sources: [] });
    expect(afterReload).toEqual(before);
    expect(await agent.context.snapshot()).toEqual(before);
  });
});

type ProposedAgentOptions = AgentOptions & {
  context?: {
    manager: "file" | "inline";
    maxTokens?: number;
  };
};

type ProposedSDKAgent = SDKAgent & {
  context: {
    snapshot(): Promise<unknown>;
  };
};
