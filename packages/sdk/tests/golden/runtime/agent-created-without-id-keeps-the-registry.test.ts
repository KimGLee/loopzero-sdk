import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { Agent } from "../../../src/index.js";
import {
  clearAgentRegistry,
  invalidateRegistryHydration,
} from "../../../src/internal/runtime/registry/agent-registry.js";

/*
 * A process that creates an agent without an agentId has never read the registry of its cwd. The
 * entries already on disk must survive the save that registers the new agent.
 */

let cwd: string;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "loopzero-registry-auto-id-"));
  clearAgentRegistry();
  invalidateRegistryHydration();
});

afterEach(async () => {
  clearAgentRegistry();
  invalidateRegistryHydration();
  await rm(cwd, { recursive: true, force: true });
});

const options = () => ({
  apiKey: "loopzero_test_registry_auto_id",
  model: { id: "google/gemini-2.0-flash-001" },
  local: { cwd },
});

it("keeps the agents another process registered when an agent is created without an agentId", async () => {
  const earlier = await Agent.create({ ...options(), agentId: "user-a" });
  await earlier.dispose();
  clearAgentRegistry();
  invalidateRegistryHydration();

  const fresh = await Agent.create(options());
  await fresh.dispose();
  clearAgentRegistry();
  invalidateRegistryHydration();

  const raw = await readFile(join(cwd, ".loopzero", "agents", "registry.json"), "utf8");
  const ids = Object.keys((JSON.parse(raw) as { data: Record<string, unknown> }).data);
  expect(ids.sort()).toEqual(["user-a", fresh.agentId].sort());
  const resumed = await Agent.resume("user-a", { local: { cwd } });
  expect(resumed.agentId).toBe("user-a");
  await resumed.dispose();
});
