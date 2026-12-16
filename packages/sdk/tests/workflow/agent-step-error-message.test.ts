import { expect, it } from "vitest";
import type { SDKAgent } from "../../src/types/agent.js";
import { agentStep, Workflow } from "../../src/workflow.js";

it("a failed agent step keeps the provider's message", async () => {
  const message = "openrouter API error: auth_failed (HTTP 401): bad key";
  const failed = { status: "error", error: { message, code: "auth_failed" } };
  const agent = {
    agentId: "a",
    send: async () => ({ wait: async () => failed }),
  } as unknown as SDKAgent;
  const wf = Workflow.create({ name: "w" })
    .then(agentStep("s", agent, () => "go"))
    .commit();

  const run = await wf.run("in");

  expect(run.status).toBe("failed");
  expect(run.stepResults[0]?.error).toMatchObject({ message });
});
