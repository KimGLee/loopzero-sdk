import { describe, expect, it } from "vitest";
import { HostedSandbox, type HostedSandboxDriver } from "../../src/sandbox/index.js";
import { createFakeSandboxHost, hostedSandboxConformanceCases } from "../../src/testing/index.js";

class GoneError extends Error {}

function fakeProvider() {
  const host = createFakeSandboxHost();
  const alive = (id: string): string => {
    if (!host.has(id)) throw new GoneError(id);
    return id;
  };
  const driver: HostedSandboxDriver<string> = {
    provider: "fake",
    create: () => host.create(),
    find: async (id) => alive(id),
    idOf: (id) => id,
    run: async (id, command, options) => host.run(alive(id), command, options),
    write: async (id, path, content) => host.write(alive(id), path, content),
    destroy: async (id) => host.destroy(alive(id)),
    isGone: (error) => error instanceof GoneError,
  };
  return { host, driver };
}

describe("HostedSandbox", () => {
  const { host, driver } = fakeProvider();
  const cases = hostedSandboxConformanceCases({
    connect: (options) => HostedSandbox.connect(driver, options),
    expire: (id) => host.destroy(id),
  });
  for (const { name, run } of cases) it(name, run);

  it("passes on an error that does not mean the sandbox is gone", async () => {
    const failing = { ...driver, find: async () => Promise.reject(new Error("quota exceeded")) };

    await expect(HostedSandbox.connect(failing, { sandboxId: "sbx-9" })).rejects.toThrow(
      "quota exceeded",
    );
  });

  it("tells a command killed early from one that ran out of time", async () => {
    const sandbox = await HostedSandbox.connect(driver);

    const ran = await sandbox.execute("kill -9 $$");
    await sandbox.dispose();

    expect([ran.exitCode, ran.timedOut]).toEqual([137, false]);
  });
});
