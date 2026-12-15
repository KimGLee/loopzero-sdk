import { NotFoundError, type Sandbox } from "@daytona/sdk/v2";
import { createFakeSandboxHost, hostedSandboxConformanceCases } from "loopzero-sdk/testing";
import { describe, expect, it } from "vitest";
import { connectDaytonaSandbox, type DaytonaClient } from "../src/index.js";

type UsedSandbox = Pick<Sandbox, "id" | "state" | "exec"> & {
  readonly fs: Pick<Sandbox["fs"], "writeBytes">;
};

/** A Daytona client over directories of this computer, with the shapes `@daytona/sdk` declares. */
function fakeDaytona() {
  const host = createFakeSandboxHost();
  const states = new Map<string, Sandbox["state"]>();
  const calls: string[] = [];
  const assertExists = (id: string): void => {
    if (!host.has(id)) throw new NotFoundError(`sandbox ${id} not found`, { statusCode: 404 });
  };
  const handle = (id: string): Sandbox => {
    const sandbox: UsedSandbox = {
      id,
      get state() {
        return states.get(id) ?? "unknown";
      },
      async exec(command, options) {
        assertExists(id);
        if (typeof command !== "string") throw new Error("expected a shell command");
        const { exitCode, ...output } = await host.run(id, command, {
          cwd: options?.cwd ?? "/",
          env: options?.env,
          timeoutMs: (options?.executionTimeoutSeconds ?? 60) * 1_000,
        });
        const signaled = exitCode > 128;
        return {
          ...output,
          output: output.stdout + output.stderr,
          processId: "p1",
          logs: [],
          ...(signaled ? { reason: "signaled", signal: "KILL" } : { reason: "exited", exitCode }),
        };
      },
      fs: {
        async writeBytes(path, data) {
          assertExists(id);
          await host.write(id, path, data as Uint8Array);
        },
      },
    };
    return sandbox as Sandbox;
  };
  const idOf = (sandbox: Sandbox | string) => (typeof sandbox === "string" ? sandbox : sandbox.id);
  const client: DaytonaClient = {
    async create(...args: unknown[]) {
      calls.push(`create ${JSON.stringify(args)}`);
      const id = await host.create();
      states.set(id, "started");
      return handle(id);
    },
    async get(id) {
      assertExists(id);
      return handle(id);
    },
    async start(sandbox) {
      calls.push(`start ${idOf(sandbox)}`);
      states.set(idOf(sandbox), "started");
    },
    async delete(sandbox) {
      assertExists(idOf(sandbox));
      await host.destroy(idOf(sandbox));
    },
  };
  return { client, host, states, calls };
}

describe("daytona sandbox", () => {
  const { client, host } = fakeDaytona();
  const cases = hostedSandboxConformanceCases({
    connect: (options) => connectDaytonaSandbox({ client, ...options }),
    expire: (id) => host.destroy(id),
  });
  for (const { name, run } of cases) it(name, run);

  it("starts a stopped sandbox when it reattaches", async () => {
    const daytona = fakeDaytona();
    const first = await connectDaytonaSandbox({ client: daytona.client });
    daytona.states.set(first.sandboxId, "stopped");

    await connectDaytonaSandbox({ client: daytona.client, sandboxId: first.sandboxId });

    expect(daytona.calls).toEqual(["create [null,null]", `start ${first.sandboxId}`]);
    await first.dispose();
  });

  it("does not reattach to a sandbox Daytona is deleting", async () => {
    const { client: deleting, states } = fakeDaytona();
    const first = await connectDaytonaSandbox({ client: deleting });
    states.set(first.sandboxId, "destroying");

    await expect(
      connectDaytonaSandbox({
        client: deleting,
        sandboxId: first.sandboxId,
        reattach: "required",
      }),
    ).rejects.toMatchObject({ code: "sandbox_reattach_failed" });
    await first.dispose();
  });

  it("creates with the image and options it is given", async () => {
    const daytona = fakeDaytona();
    const sandbox = await connectDaytonaSandbox({
      client: daytona.client,
      image: "node:22",
      create: { persistent: true },
    });

    expect(daytona.calls).toEqual(['create ["node:22",{"persistent":true}]']);
    await sandbox.dispose();
  });
});
