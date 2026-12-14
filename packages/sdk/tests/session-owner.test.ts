import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  Agent,
  InMemorySessionStore,
  SessionOwnerError,
  type SessionStore,
  transferSession,
} from "../src/index.js";
import { clearAgentRegistry } from "../src/internal/runtime/registry/agent-registry.js";
import { removeTempDirRobust } from "./helpers/temp-workspace.js";

const dirs: string[] = [];
async function tmp(prefix: string): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterEach(async () => {
  clearAgentRegistry();
  for (const d of dirs.splice(0)) await removeTempDirRobust(d);
});

async function agentOn(store: SessionStore, agentId: string, sessionOwnerId?: string) {
  const cwd = await tmp("loopzero-owner-cwd-");
  return Agent.create({
    agentId,
    apiKey: "loopzero_test_owner",
    model: { id: "claude-sonnet-4-6" },
    memory: { enabled: false },
    local: { cwd, sessionStore: store, registry: false, sessionOwnerId },
  });
}

async function refusalOf(run: () => Promise<unknown>): Promise<SessionOwnerError> {
  const error = await run().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SessionOwnerError);
  return error as SessionOwnerError;
}

describe("session owner", () => {
  it("records the owner of a new session when the agent is created", async () => {
    const store = new InMemorySessionStore();

    const agent = await agentOn(store, "owned-session", "alice");
    await agent.dispose();

    expect(await store.readOwner("owned-session")).toBe("alice");
  });

  it("refuses to open a session another owner holds", async () => {
    const store = new InMemorySessionStore();
    await store.writeOwner("held-session", "alice");

    const refusal = await refusalOf(() => agentOn(store, "held-session", "bob"));

    expect(refusal.code).toBe("session_owner_mismatch");
    expect(await store.readOwner("held-session")).toBe("alice");
  });

  it("refuses a transfer when no policy is given", async () => {
    const store = new InMemorySessionStore();
    await store.writeOwner("s", "alice");

    const refusal = await refusalOf(() => transferSession(store, "s", "bob"));

    expect(refusal.code).toBe("session_transfer_no_policy");
    expect(await store.readOwner("s")).toBe("alice");
  });

  it("moves the session to the new owner when the policy allows it", async () => {
    const store = new InMemorySessionStore();
    await store.writeOwner("s", "alice");
    const asked: unknown[] = [];

    const result = await transferSession(store, "s", "bob", {
      policy: (request) => {
        asked.push(request);
        return true;
      },
    });

    expect(result).toEqual({ from: "alice", to: "bob" });
    expect(asked).toEqual([{ agentId: "s", from: "alice", to: "bob" }]);
    expect(await store.readOwner("s")).toBe("bob");
  });

  it("keeps the owner when the policy denies the transfer", async () => {
    const store = new InMemorySessionStore();
    await store.writeOwner("s", "alice");

    const refusal = await refusalOf(() =>
      transferSession(store, "s", "bob", { policy: async () => false }),
    );

    expect(refusal.code).toBe("session_transfer_denied");
    expect(await store.readOwner("s")).toBe("alice");
  });

  it("refuses an owner on a store that cannot keep one", async () => {
    const store: SessionStore = {
      readRecords: async () => [],
      appendRecords: async () => undefined,
    };

    const refusal = await refusalOf(() =>
      transferSession(store, "s", "bob", { policy: () => true }),
    );

    expect(refusal.code).toBe("session_owner_unsupported");
  });
});
