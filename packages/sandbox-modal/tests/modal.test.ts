import { createFakeSandboxHost, hostedSandboxConformanceCases } from "loopzero-sdk/testing";
import {
  type App,
  type ContainerProcess,
  type Image,
  NotFoundError,
  type Sandbox,
  type SandboxExecParams,
} from "modal";
import { describe, expect, it } from "vitest";
import { connectModalSandbox, type ModalSandboxOptions } from "../src/index.js";

type UsedSandbox = Pick<Sandbox, "sandboxId" | "poll"> & {
  exec(command: string[], params?: SandboxExecParams): Promise<ContainerProcess<string>>;
  terminate(): Promise<void>;
  readonly filesystem: Pick<Sandbox["filesystem"], "writeBytes">;
};

const app = { appId: "ap-1" } as App;
const image = { imageId: "im-1" } as Image;

async function* deadlineAfter(text: string): AsyncGenerator<string> {
  yield text;
  throw new Error("Deadline exceeded while reading from exec 1");
}

/**
 * Modal's sandboxes over directories of this computer, with the shapes `modal` declares. As in
 * modal 0.12, a command past its limit makes `wait()` and both streams fail, and `fromId` answers
 * for a sandbox that has ended.
 */
function fakeModal() {
  const host = createFakeSandboxHost();
  const created: unknown[] = [];
  const handle = (sandboxId: string): Sandbox => {
    const assertRunning = (): void => {
      if (!host.has(sandboxId)) throw new Error("Sandbox has already shut down");
    };
    const sandbox: UsedSandbox = {
      sandboxId,
      poll: async () => (host.has(sandboxId) ? null : 0),
      async exec(command, params) {
        assertRunning();
        expect(command.slice(0, 2)).toEqual(["sh", "-c"]);
        const ran = await host.run(sandboxId, command[2] ?? "", {
          cwd: params?.workdir ?? "/",
          env: params?.env,
          timeoutMs: params?.timeoutMs,
        });
        const late = ran.exitCode === 137;
        const stream = (text: string) =>
          ReadableStream.from(late ? deadlineAfter(text) : [text]) as ContainerProcess["stdout"];
        const process: Pick<ContainerProcess<string>, "stdout" | "stderr" | "wait"> = {
          stdout: stream(ran.stdout),
          stderr: stream(ran.stderr),
          async wait() {
            if (late) throw new Error("Deadline exceeded while waiting for exec 1");
            return ran.exitCode;
          },
        };
        return process as ContainerProcess<string>;
      },
      async terminate() {
        if (host.has(sandboxId)) await host.destroy(sandboxId);
      },
      filesystem: {
        async writeBytes(data, path) {
          assertRunning();
          await host.write(sandboxId, path, data as Uint8Array);
        },
      },
    };
    return sandbox as unknown as Sandbox;
  };
  const sandboxes: ModalSandboxOptions["sandboxes"] = {
    async create(...args) {
      created.push(args);
      return handle(await host.create());
    },
    async fromId(sandboxId) {
      if (!sandboxId.startsWith("sbx-")) throw new NotFoundError(`Sandbox ${sandboxId} not found`);
      return handle(sandboxId);
    },
  };
  return { sandboxes, host, created };
}

describe("modal sandbox", () => {
  const { sandboxes, host } = fakeModal();
  const cases = hostedSandboxConformanceCases({
    connect: (options) => connectModalSandbox({ sandboxes, app, image, ...options }),
    expire: (id) => host.destroy(id),
  });
  for (const { name, run } of cases) it(name, run);

  it("keeps what a command printed before its limit", async () => {
    const sandbox = await connectModalSandbox({ sandboxes, app, image });

    const ran = await sandbox.execute("echo started; sleep 20", { timeoutMs: 500 });
    await sandbox.dispose();

    expect(ran).toEqual({ stdout: "started\n", stderr: "", exitCode: 124, timedOut: true });
  });

  it("creates with the app, image and options it is given", async () => {
    const modal = fakeModal();
    const create = { timeoutMs: 3_600_000, blockNetwork: true };
    const sandbox = await connectModalSandbox({
      sandboxes: modal.sandboxes,
      app,
      image,
      create,
    });

    expect(modal.created).toEqual([[app, image, create]]);
    await sandbox.dispose();
  });
});
