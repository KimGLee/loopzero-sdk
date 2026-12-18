/**
 * A tool that fails on three consecutive rounds stops the run with status "error".
 *
 * `RunResult.error` is documented as populated whenever the status is "error". The loop stopped at
 * the failure limit without recording why, so `run.wait()` returned the status alone and an agent
 * created with `throwOnError` resolved instead of rejecting.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent } from "../src/agent.js";
import { AgentRunError } from "../src/errors.js";
import { startScriptedModelServer } from "../src/testing/index.js";
import type { AgentOptions } from "../src/types/agent.js";
import { createTempWorkspace, type TempWorkspace } from "./helpers/temp-workspace.js";

let workspace: TempWorkspace;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  workspace = await createTempWorkspace();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await workspace.cleanup();
});

async function failingAgent(
  options: Partial<AgentOptions> = {},
): Promise<{ agent: Awaited<ReturnType<typeof Agent.create>>; failures: () => number }> {
  const steps = [1, 2, 3].map((n) => ({ toolCalls: [{ name: "probe", input: { n } }] }));
  const server = await startScriptedModelServer({ steps });
  cleanups.push(async () => {
    server.assertConsumed();
    await server.close();
  });
  let failures = 0;
  const agent = await Agent.create({
    apiKey: "local",
    model: server.model,
    local: { cwd: workspace.cwd },
    tools: [
      {
        name: "probe",
        description: "Probe",
        inputSchema: { type: "object" },
        handler() {
          failures += 1;
          throw new Error("Probe failed");
        },
      },
    ],
    ...options,
  });
  cleanups.push(() => agent.dispose());
  return { agent, failures: () => failures };
}

describe("three consecutive tool failures", () => {
  it("end the run with a structured error", async () => {
    const { agent, failures } = await failingAgent();

    const result = await (await agent.send("Probe")).wait();

    expect(failures()).toBe(3);
    expect(result.status).toBe("error");
    expect(result.error).toMatchObject({
      code: "tool_runtime_error",
      message: expect.stringContaining("Probe failed"),
    });
    expect(result.error?.cause).toBeInstanceOf(AgentRunError);
    expect(result.error?.cause).toMatchObject({ code: "tool_runtime_error" });
  });

  it("reject run.wait() under throwOnError", async () => {
    const { agent } = await failingAgent({ throwOnError: true });

    const run = await agent.send("Probe");

    await expect(run.wait()).rejects.toSatisfy(
      (error) =>
        error instanceof AgentRunError &&
        error.code === "tool_runtime_error" &&
        error.message.includes("Probe failed"),
    );
  });
});
