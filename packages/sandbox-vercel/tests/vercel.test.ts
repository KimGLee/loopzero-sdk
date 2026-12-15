import { APIError, type CommandFinished, type Sandbox } from "@vercel/sandbox";
import { createFakeSandboxHost, hostedSandboxConformanceCases } from "loopzero-sdk/testing";
import { describe, expect, it } from "vitest";
import { connectVercelSandbox } from "../src/index.js";

type UsedSandbox = Pick<Sandbox, "name" | "writeFiles" | "delete"> & {
  runCommand(params: Parameters<Sandbox["runCommand"]>[0]): Promise<CommandFinished>;
};

/** The `Sandbox` class over directories of this computer, with the shapes `@vercel/sandbox` declares. */
function fakeVercel() {
  const host = createFakeSandboxHost();
  const assertExists = (name: string): void => {
    if (!host.has(name)) throw new APIError(new Response(null, { status: 404 }));
  };
  const handle = (name: string): Sandbox => {
    const sandbox: UsedSandbox = {
      name,
      async runCommand(params) {
        assertExists(name);
        if (typeof params === "string") throw new Error("expected the object form");
        expect([params.cmd, params.args?.[0]]).toEqual(["sh", "-c"]);
        const ran = await host.run(name, params.args?.[1] ?? "", {
          cwd: params.cwd ?? "/",
          env: params.env,
          timeoutMs: params.timeoutMs,
        });
        const finished: Pick<CommandFinished, "exitCode" | "stdout" | "stderr"> = {
          exitCode: ran.exitCode,
          stdout: async () => ran.stdout,
          stderr: async () => ran.stderr,
        };
        return finished as CommandFinished;
      },
      async writeFiles(files) {
        assertExists(name);
        for (const file of files) {
          if (!("content" in file)) throw new Error("expected the content of the file");
          await host.write(name, file.path, file.content as Uint8Array);
        }
      },
      async delete() {
        assertExists(name);
        await host.destroy(name);
      },
    };
    return sandbox as unknown as Sandbox;
  };
  return {
    host,
    create: async () => handle(await host.create()),
    async get(name: string) {
      assertExists(name);
      return handle(name);
    },
  };
}

describe("vercel sandbox", () => {
  const { host, ...vercel } = fakeVercel();
  const cases = hostedSandboxConformanceCases({
    connect: (options) => connectVercelSandbox({ ...vercel, ...options }),
    expire: (id) => host.destroy(id),
  });
  for (const { name, run } of cases) it(name, run);

  it("does not take a refused token for a missing sandbox", async () => {
    const { host: _host, ...fake } = fakeVercel();
    const refusal = new APIError(new Response(null, { status: 403 }));
    const get = () => Promise.reject(refusal);

    await expect(connectVercelSandbox({ ...fake, get, sandboxId: "mine" })).rejects.toBe(refusal);
  });
});
