import { describe, expect, it } from "vitest";
import {
  E2BSandbox,
  type E2BSandboxClass,
  type E2BSandboxHandle,
  SandboxReattachError,
} from "../../src/sandbox/index.js";
import { SandboxNotAvailableError } from "../../src/sandbox/types.js";

function notFound(id: string): Error {
  return Object.assign(new Error(`sandbox ${id} not found`), { name: "NotFoundError" });
}

/** An `e2b` `Sandbox` class in memory: `create` mints ids, `connect` finds live ones. */
function fakeE2B() {
  const live = new Map<string, { killed: boolean }>();
  let minted = 0;
  const calls: string[] = [];
  const handle = (sandboxId: string): E2BSandboxHandle & { sandboxId: string } => ({
    sandboxId,
    commands: { run: async () => ({ stdout: sandboxId, stderr: "", exitCode: 0 }) },
    files: { write: async () => undefined },
    kill: async () => {
      const state = live.get(sandboxId);
      if (state) state.killed = true;
      live.delete(sandboxId);
    },
  });
  const e2b: E2BSandboxClass = {
    create: async () => {
      minted += 1;
      const id = `sbx-${minted}`;
      live.set(id, { killed: false });
      calls.push(`create ${id}`);
      return handle(id);
    },
    connect: async (sandboxId) => {
      calls.push(`connect ${sandboxId}`);
      if (!live.has(sandboxId)) throw notFound(sandboxId);
      return handle(sandboxId);
    },
  };
  return { e2b, live, calls };
}

async function refusalOf(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => undefined,
    (e: unknown) => e,
  );
}

describe("E2BSandbox lifecycle", () => {
  it("creates a sandbox when no id is given", async () => {
    const { e2b } = fakeE2B();

    const sandbox = await E2BSandbox.connect({ e2b, apiKey: "test" });

    expect(await sandbox.start?.()).toEqual({ outcome: "created", sandboxId: "sbx-1" });
    expect(sandbox.sandboxId).toBe("sbx-1");
  });

  it("reattaches to a sandbox that still exists", async () => {
    const { e2b } = fakeE2B();
    const first = await E2BSandbox.connect({ e2b, apiKey: "test" });

    const second = await E2BSandbox.connect({ e2b, apiKey: "test", sandboxId: first.sandboxId });

    expect(await second.start?.()).toEqual({ outcome: "connected", sandboxId: "sbx-1" });
  });

  it("refuses a missing sandbox when reattach is required, creating nothing", async () => {
    const { e2b, calls } = fakeE2B();

    const refusal = await refusalOf(() =>
      E2BSandbox.connect({ e2b, apiKey: "test", sandboxId: "sbx-gone", reattach: "required" }),
    );

    expect(refusal).toBeInstanceOf(SandboxReattachError);
    expect((refusal as SandboxReattachError).code).toBe("sandbox_reattach_failed");
    expect(calls).toEqual(["connect sbx-gone"]);
  });

  it("creates a new sandbox for a missing one when reattach is best-effort", async () => {
    const { e2b } = fakeE2B();

    const sandbox = await E2BSandbox.connect({ e2b, apiKey: "test", sandboxId: "sbx-gone" });

    expect(await sandbox.start?.()).toEqual({ outcome: "created", sandboxId: "sbx-1" });
  });

  it("restart reports a sandbox that is gone as not available", async () => {
    const { e2b, live } = fakeE2B();
    const sandbox = await E2BSandbox.connect({ e2b, apiKey: "test" });
    live.clear();

    await expect(sandbox.restart?.()).rejects.toBeInstanceOf(SandboxNotAvailableError);
  });

  it("reset replaces the sandbox and runs commands in the new one", async () => {
    const { e2b, live } = fakeE2B();
    const sandbox = await E2BSandbox.connect({ e2b, apiKey: "test" });

    const result = await sandbox.reset?.();

    expect(result).toEqual({ outcome: "created", sandboxId: "sbx-2" });
    expect(live.has("sbx-1")).toBe(false);
    expect((await sandbox.execute("whoami")).stdout).toBe("sbx-2");
  });

  it("leaves a sandbox built from a handle without restart or reset", () => {
    const { e2b } = fakeE2B();
    void e2b;
    const sandbox = new E2BSandbox({
      sandbox: {
        commands: { run: async () => ({ stdout: "", stderr: "", exitCode: 0 }) },
        files: { write: async () => undefined },
        kill: async () => undefined,
      },
    });

    expect(sandbox.restart).toBeUndefined();
    expect(sandbox.reset).toBeUndefined();
  });
});
