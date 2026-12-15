/** `loopzero-sandbox-vercel`: an agent's commands in a Vercel Sandbox. */

import { APIError, Sandbox } from "@vercel/sandbox";
import {
  HostedSandbox,
  type HostedSandboxDriver,
  type HostedSandboxOptions,
} from "loopzero-sdk/sandbox";

/** What {@link connectVercelSandbox} calls on the `Sandbox` class. */
export type VercelSandboxClass = Pick<typeof Sandbox, "create" | "get">;

/** Where the sandbox lives. Omitted, `@vercel/sandbox` reads the project's OIDC token. */
export interface VercelCredentials {
  readonly token: string;
  readonly teamId: string;
  readonly projectId: string;
}

/** Options of {@link connectVercelSandbox}. `sandboxId` is the sandbox's name on Vercel. */
export interface VercelSandboxOptions extends HostedSandboxOptions {
  readonly credentials?: VercelCredentials;
  /** The options of `Sandbox.create` for a new sandbox. */
  readonly create?: Parameters<typeof Sandbox.create>[0];
  /** The `Sandbox` class. Omitted, the one of the installed `@vercel/sandbox`. */
  readonly vercel?: VercelSandboxClass;
}

/** The directory `@vercel/sandbox` starts commands in. */
const WORK_DIR = "/vercel/sandbox";

function driverFor(options: VercelSandboxOptions): HostedSandboxDriver<Sandbox> {
  const { credentials = {}, create, vercel = Sandbox } = options;
  return {
    provider: "vercel",
    create: () => vercel.create({ ...create, ...credentials }),
    find: (name) => vercel.get({ name, resume: true, ...credentials }),
    idOf: (sandbox) => sandbox.name,
    async run(sandbox, command, { cwd, env, timeoutMs }) {
      const ran = await sandbox.runCommand({
        cmd: "sh",
        args: ["-c", command],
        cwd,
        env: { ...env },
        timeoutMs,
      });
      const [stdout, stderr] = await Promise.all([ran.stdout(), ran.stderr()]);
      return { stdout, stderr, exitCode: ran.exitCode };
    },
    write: (sandbox, path, content) => sandbox.writeFiles([{ path, content }]),
    async destroy(sandbox) {
      await sandbox.delete();
    },
    isGone: (error) => error instanceof APIError && [404, 410].includes(error.response.status),
  };
}

/**
 * Creates a Vercel Sandbox, or reattaches to the one named `sandboxId`, resuming it. Pass the result
 * wherever a `SandboxBackend` goes.
 */
export function connectVercelSandbox(
  options: VercelSandboxOptions = {},
): Promise<HostedSandbox<Sandbox>> {
  return HostedSandbox.connect(driverFor(options), { workDir: WORK_DIR, ...options });
}
