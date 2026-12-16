import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type CustomTool } from "loopzero-sdk";
import { expect, it } from "vitest";
import { Handoff } from "../src/handoff.js";

it("a transfer tool is named after the agent Agent.create was given", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "handoff-name-"));
  const billing = await Agent.create({
    apiKey: "loopzero_test_dummy",
    model: { id: "openai/gpt-4o-mini" },
    name: "billing",
    local: { cwd },
  });
  const tools: CustomTool[] = [];

  const plugin = Handoff.asPlugin({ parentAgentId: "triage", targets: [billing] });
  const { register } = plugin as unknown as { register: (ctx: unknown) => Promise<void> };
  await register({ registerTool: (tool: CustomTool) => tools.push(tool) });

  expect(tools.map((tool) => tool.name)).toEqual(["transfer_to_billing"]);
  await billing.dispose();
});
