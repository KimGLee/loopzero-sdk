/** `loopzero-sandbox-modal`: an agent's commands in a Modal Sandbox. */

import {
  HostedSandbox,
  type HostedSandboxDriver,
  type HostedSandboxOptions,
} from "loopzero-sdk/sandbox";

/** What this package uses of a running command of `modal`. */
export interface ModalProcess {
  readonly stdout: AsyncIterable<string>;
  readonly stderr: AsyncIterable<string>;
  wait(): Promise<number>;
}

/** What this package uses of the `Sandbox` of `modal`. */
export interface ModalSandbox {
  readonly sandboxId: string;
  readonly filesystem: { writeBytes(data: Uint8Array, path: string): Promise<void> };
  poll(): Promise<number | null>;
  exec(
    command: string[],
    params: { workdir: string; env: Record<string, string>; timeoutMs: number },
  ): Promise<ModalProcess>;
  terminate(): Promise<void>;
}

/** Options of {@link connectModalSandbox}. */
export interface ModalSandboxOptions extends HostedSandboxOptions {
  /**
   * A new sandbox: `() => modal.sandboxes.create(app, image, { timeoutMs })`. Modal ends a sandbox
   * after 5 minutes unless `timeoutMs` says otherwise.
   */
  readonly create: () => Promise<ModalSandbox>;
  /** One that exists: `(id) => modal.sandboxes.fromId(id)`. */
  readonly fromId: (sandboxId: string) => Promise<ModalSandbox>;
}

/** A sandbox that has ended still answers `fromId`, so this is how the driver says it is gone. */
class SandboxEnded extends Error {}

/** Modal's client gives up on a command past its limit with a plain error that says so. */
function isDeadline(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Deadline exceeded");
}

/** Everything a stream sends, keeping what arrived before the command's limit. */
async function textOf(stream: AsyncIterable<string>): Promise<string> {
  let text = "";
  try {
    for await (const chunk of stream) text += chunk;
  } catch (error) {
    if (!isDeadline(error)) throw error;
  }
  return text;
}

async function exitOf(process: ModalProcess): Promise<{ exitCode: number; timedOut?: true }> {
  try {
    return { exitCode: await process.wait() };
  } catch (error) {
    if (isDeadline(error)) return { exitCode: 124, timedOut: true };
    throw error;
  }
}

function driverFor({ create, fromId }: ModalSandboxOptions): HostedSandboxDriver<ModalSandbox> {
  const assertRunning = async (sandbox: ModalSandbox): Promise<void> => {
    if ((await sandbox.poll()) !== null) throw new SandboxEnded(sandbox.sandboxId);
  };
  return {
    provider: "modal",
    create,
    async find(sandboxId) {
      const sandbox = await fromId(sandboxId);
      await assertRunning(sandbox);
      return sandbox;
    },
    idOf: (sandbox) => sandbox.sandboxId,
    async run(sandbox, command, { cwd, env, timeoutMs }) {
      try {
        const process = await sandbox.exec(["sh", "-c", command], {
          workdir: cwd,
          env: { ...env },
          timeoutMs,
        });
        const [stdout, stderr, exit] = await Promise.all([
          textOf(process.stdout),
          textOf(process.stderr),
          exitOf(process),
        ]);
        return { stdout, stderr, ...exit };
      } catch (error) {
        await assertRunning(sandbox);
        throw error;
      }
    },
    write: (sandbox, path, content) => sandbox.filesystem.writeBytes(content, path),
    destroy: (sandbox) => sandbox.terminate(),
    isGone: (error) =>
      error instanceof SandboxEnded || (error instanceof Error && error.name === "NotFoundError"),
  };
}

/**
 * Creates a Modal Sandbox, or reattaches to `sandboxId` while it runs. Pass the result wherever a
 * `SandboxBackend` goes.
 */
export function connectModalSandbox(
  options: ModalSandboxOptions,
): Promise<HostedSandbox<ModalSandbox>> {
  return HostedSandbox.connect(driverFor(options), options);
}
