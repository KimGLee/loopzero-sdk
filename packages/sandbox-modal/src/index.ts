/** `loopzero-sandbox-modal`: an agent's commands in a Modal Sandbox. */

import {
  HostedSandbox,
  type HostedSandboxDriver,
  type HostedSandboxOptions,
} from "loopzero-sdk/sandbox";
import {
  type App,
  type ContainerProcess,
  type Image,
  NotFoundError,
  type Sandbox,
  type SandboxCreateParams,
  type SandboxService,
} from "modal";

/** Options of {@link connectModalSandbox}. */
export interface ModalSandboxOptions extends HostedSandboxOptions {
  /** `new ModalClient().sandboxes`. */
  readonly sandboxes: Pick<SandboxService, "create" | "fromId">;
  /** The app a new sandbox belongs to, from `client.apps.fromName`. */
  readonly app: App;
  /** The image of a new sandbox, from `client.images`. */
  readonly image: Image;
  /** The other options of `sandboxes.create`. Modal ends a sandbox after 5 minutes unless `timeoutMs` says otherwise. */
  readonly create?: SandboxCreateParams;
}

/** A sandbox that has ended still answers `fromId`, so this is how the driver says it is gone. */
class SandboxEnded extends Error {}

/** Modal's client gives up on a command past its limit with a plain error that says so. */
function isDeadline(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Deadline exceeded");
}

/** Everything a stream sends, keeping what arrived before the command's limit. */
async function textOf(stream: ContainerProcess<string>["stdout"]): Promise<string> {
  let text = "";
  try {
    for await (const chunk of stream) text += chunk;
  } catch (error) {
    if (!isDeadline(error)) throw error;
  }
  return text;
}

async function exitOf(
  process: ContainerProcess<string>,
): Promise<{ exitCode: number; timedOut?: true }> {
  try {
    return { exitCode: await process.wait() };
  } catch (error) {
    if (isDeadline(error)) return { exitCode: 124, timedOut: true };
    throw error;
  }
}

function driverFor(options: ModalSandboxOptions): HostedSandboxDriver<Sandbox> {
  const { sandboxes, app, image, create } = options;
  const assertRunning = async (sandbox: Sandbox): Promise<void> => {
    if ((await sandbox.poll()) !== null) throw new SandboxEnded(sandbox.sandboxId);
  };
  return {
    provider: "modal",
    create: () => sandboxes.create(app, image, create),
    async find(sandboxId) {
      const sandbox = await sandboxes.fromId(sandboxId);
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
    isGone: (error) => error instanceof NotFoundError || error instanceof SandboxEnded,
  };
}

/**
 * Creates a Modal Sandbox, or reattaches to `sandboxId` while it runs. Pass the result wherever a
 * `SandboxBackend` goes.
 */
export function connectModalSandbox(options: ModalSandboxOptions): Promise<HostedSandbox<Sandbox>> {
  return HostedSandbox.connect(driverFor(options), options);
}
