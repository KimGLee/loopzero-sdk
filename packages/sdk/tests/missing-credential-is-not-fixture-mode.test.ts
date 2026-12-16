import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent } from "../src/agent.js";
import {
  clearAgentRegistry,
  flushRegistrySaves,
  invalidateRegistryHydration,
} from "../src/internal/runtime/registry/agent-registry.js";
import { createTempWorkspace, type TempWorkspace } from "./helpers/temp-workspace.js";

/* A canned answer is for a `loopzero_test_*` key. A run with no usable credential has to fail. */
describe("a local run without a credential", () => {
  let workspace: TempWorkspace;
  let sent: Array<string | null>;

  beforeEach(async () => {
    workspace = await createTempWorkspace();
    sent = [];
    // The login of whoever runs the suite must not count as a credential.
    vi.stubEnv("LOOPZERO_AUTH_HOME", join(workspace.cwd, "auth"));
    for (const name of [
      "LOOPZERO_API_KEY",
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "OPENROUTER_API_KEY",
    ]) {
      vi.stubEnv(name, "");
    }
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("authorization"));
      return new Response("{}", { status: 401 });
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await workspace.cleanup();
  });

  it("fails an agent resumed without its key", async () => {
    const local = { cwd: workspace.cwd };
    const model = { id: "openai/gpt-4o-mini" };
    const created = await Agent.create({
      apiKey: `sk-${"x".repeat(48)}`,
      agentId: "resumed-without-key",
      model,
      local,
    });
    await created.dispose();
    // Another process: the saved agent is read back from disk, where no key is ever written.
    await flushRegistrySaves();
    clearAgentRegistry();
    invalidateRegistryHydration();

    const agent = await Agent.resume("resumed-without-key", { local });
    const result = await (await agent.send("hi")).wait();
    await agent.dispose();

    expect(result.status).toBe("error");
    expect(result.error?.message).toContain("OPENAI_API_KEY");
    expect(sent).toEqual([]);
  });

  it("never sends the path of a Google credentials file as the token", async () => {
    vi.stubEnv("GOOGLE_CLOUD_PROJECT", "demo");
    const path = join(workspace.cwd, "sa-key.json");
    await writeFile(path, "{}");
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", path);

    const agent = await Agent.create({
      model: { id: "vertex/google/gemini-2.0-flash-001" },
      local: { cwd: workspace.cwd },
    });
    const result = await (await agent.send("hi")).wait();
    await agent.dispose();

    expect(result.status).toBe("error");
    expect(sent.filter((header) => header?.includes(path))).toEqual([]);
  });
});
