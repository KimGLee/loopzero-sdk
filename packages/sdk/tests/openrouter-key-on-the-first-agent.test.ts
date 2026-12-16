import { expect, it, onTestFinished } from "vitest";
import { Agent } from "../src/agent.js";
import { createTempWorkspace } from "./helpers/temp-workspace.js";

// Alone in its file: the second agent of a process finds the provider profiles already registered.
it("accepts an OpenRouter key for an anthropic/ model id on the first agent of a process", async () => {
  const workspace = await createTempWorkspace();
  onTestFinished(() => workspace.cleanup());

  const agent = await Agent.create({
    model: { id: "anthropic/claude-sonnet-4" },
    apiKey: `sk-or-v1-${"0".repeat(64)}`,
    local: { cwd: workspace.cwd },
  });

  expect(agent.agentId).toBeTruthy();
  await agent.dispose();
});
