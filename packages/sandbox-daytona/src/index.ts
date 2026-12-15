/** `loopzero-sandbox-daytona`: an agent's commands in a Daytona sandbox. */

import type { DaytonaV2Client } from "@daytona/sdk";
import { type CreateSandboxOptions, GoneError, NotFoundError, type Sandbox } from "@daytona/sdk/v2";
import {
  HostedSandbox,
  type HostedSandboxDriver,
  type HostedSandboxOptions,
} from "loopzero-sdk/sandbox";

/** What {@link connectDaytonaSandbox} calls on the Daytona client. */
export type DaytonaClient = Pick<DaytonaV2Client, "create" | "get" | "start" | "delete">;

/** Options of {@link connectDaytonaSandbox}. */
export interface DaytonaSandboxOptions extends HostedSandboxOptions {
  /** Your Daytona client: `new Daytona({ apiKey }).v2`. */
  readonly client: DaytonaClient;
  /** The image of a new sandbox. Omitted, Daytona's default. */
  readonly image?: string;
  /** The other options of `client.create` for a new sandbox. */
  readonly create?: CreateSandboxOptions;
}

/** States a sandbox does not come back from. */
const ENDED: ReadonlySet<Sandbox["state"]> = new Set(["destroying", "destroyed"]);

function driverFor({ client, image, create }: DaytonaSandboxOptions): HostedSandboxDriver<Sandbox> {
  return {
    provider: "daytona",
    create: () => client.create(image, create),
    async find(sandboxId) {
      const sandbox = await client.get(sandboxId);
      if (ENDED.has(sandbox.state)) throw new GoneError(`sandbox ${sandboxId} is destroyed`);
      if (sandbox.state !== "started") await client.start(sandbox);
      return sandbox;
    },
    idOf: (sandbox) => sandbox.id,
    async run(sandbox, command, { cwd, env, timeoutMs }) {
      const ran = await sandbox.exec(command, {
        cwd,
        env,
        // Daytona ends the command at the first limit, and we stop waiting for it at the second.
        executionTimeoutSeconds: timeoutMs / 1_000,
        timeoutSeconds: timeoutMs / 1_000 + 5,
      });
      const { stdout, stderr, reason, exitCode } = ran;
      const ended = { stdout, stderr, exitCode: exitCode ?? (reason === "signaled" ? 137 : 1) };
      return reason === "timed_out" ? { ...ended, timedOut: true } : ended;
    },
    write: (sandbox, path, content) => sandbox.fs.writeBytes(path, content),
    destroy: (sandbox) => client.delete(sandbox),
    isGone: (error) => error instanceof NotFoundError || error instanceof GoneError,
  };
}

/**
 * Creates a Daytona sandbox, or reattaches to `sandboxId`, starting it again when it was stopped.
 * Pass the result wherever a `SandboxBackend` goes.
 */
export function connectDaytonaSandbox(
  options: DaytonaSandboxOptions,
): Promise<HostedSandbox<Sandbox>> {
  return HostedSandbox.connect(driverFor(options), options);
}
