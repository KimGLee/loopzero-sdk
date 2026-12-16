import { expect, it } from "vitest";

import { Agent } from "../src/agent.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

it("Agent.get reports a local agent with a custom id as local, with its cwd", async () => {
  const agent = await Agent.create({
    agentId: "mybot",
    apiKey: "loopzero_test_dummy",
    model: { id: "openai/gpt-4o-mini" },
    local: { sandboxOptions: { enabled: false } },
  });
  try {
    const info = await Agent.get("mybot");

    expect(info).toMatchObject({ runtime: "local", cwd: expect.any(String) });
  } finally {
    await agent.dispose();
  }
});
