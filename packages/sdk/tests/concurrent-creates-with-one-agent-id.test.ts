/**
 * An agentId names one agent. Creates that race for the same id must behave like serial ones:
 * the first wins and every other call is refused with `agent_id_already_exists`, instead of all
 * of them passing the duplicate check before any registered and overwriting each other.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agent } from "../src/agent.js";
import { ConfigurationError } from "../src/errors.js";
import { startScriptedModelServer } from "../src/testing/index.js";
import type { SDKAgent } from "../src/types/agent.js";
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

async function scriptedServer(answers: number) {
  const server = await startScriptedModelServer({
    steps: Array.from({ length: answers }, () => ({ text: "ok" })),
  });
  cleanups.push(() => server.close());
  return server;
}

describe("concurrent creates with one agentId", () => {
  it("Agent.batch runs one prompt and refuses the others with agent_id_already_exists", async () => {
    const server = await scriptedServer(3);

    const results = await Agent.batch(["a", "b", "c"], {
      concurrency: 3,
      agentId: "batch-fixed-id",
      apiKey: "local",
      model: server.model,
      local: { cwd: workspace.cwd, registry: false },
    });

    const finished = results.filter((r) => r.ok && r.result.status === "finished");
    const refused = results.flatMap((r) => (r.ok ? [] : [r.error]));
    expect(finished).toHaveLength(1);
    expect(refused).toHaveLength(2);
    for (const error of refused) {
      expect(error).toBeInstanceOf(ConfigurationError);
      expect(error.code).toBe("agent_id_already_exists");
    }
    expect(server.requests).toHaveLength(1);
  });

  it("Agent.create keeps the first agent and rejects the concurrent duplicates", async () => {
    const server = await scriptedServer(0);
    const create = () =>
      Agent.create({
        agentId: "create-fixed-id",
        apiKey: "local",
        model: server.model,
        local: { cwd: workspace.cwd, registry: false },
      });

    const settled = await Promise.allSettled([create(), create(), create()]);
    const created = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    for (const agent of created) cleanups.push(() => (agent as SDKAgent).dispose());
    const rejected = settled.flatMap((s) => (s.status === "rejected" ? [s.reason] : []));

    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(2);
    for (const error of rejected) {
      expect(error).toBeInstanceOf(ConfigurationError);
      expect((error as ConfigurationError).code).toBe("agent_id_already_exists");
    }
  });
});
