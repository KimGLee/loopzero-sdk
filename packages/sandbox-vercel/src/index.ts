/** `loopzero-sandbox-vercel`: an agent's commands in a Vercel Sandbox. */

import {
  HostedSandbox,
  type HostedSandboxDriver,
  type HostedSandboxOptions,
} from "loopzero-sdk/sandbox";

/** What this package uses of the `Sandbox` of `@vercel/sandbox`. */
export interface VercelSandbox {
  readonly name: string;
  runCommand(params: {
    cmd: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    timeoutMs: number;
  }): Promise<{ exitCode: number; stdout(): Promise<string>; stderr(): Promise<string> }>;
  writeFiles(files: { path: string; content: Uint8Array }[]): Promise<void>;
  delete(): Promise<unknown>;
}

/** Options of {@link connectVercelSandbox}. `sandboxId` is the sandbox's name on Vercel. */
export interface VercelSandboxOptions extends HostedSandboxOptions {
  /** A new sandbox: `() => Sandbox.create({ timeout })`. */
  readonly create: () => Promise<VercelSandbox>;
  /** One that exists: `(name) => Sandbox.get({ name })`. */
  readonly get: (name: string) => Promise<VercelSandbox>;
}

/** The directory `@vercel/sandbox` starts commands in. */
const WORK_DIR = "/vercel/sandbox";

/** The status of an `APIError` of `@vercel/sandbox`. */
function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } } | undefined)?.response?.status;
}

function driverFor({ create, get }: VercelSandboxOptions): HostedSandboxDriver<VercelSandbox> {
  return {
    provider: "vercel",
    create,
    find: get,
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
    isGone: (error) => [404, 410].includes(statusOf(error) ?? 0),
  };
}

/**
 * Creates a Vercel Sandbox, or reattaches to the one named `sandboxId`, which Vercel resumes when it
 * was stopped. Pass the result wherever a `SandboxBackend` goes.
 */
export function connectVercelSandbox(
  options: VercelSandboxOptions,
): Promise<HostedSandbox<VercelSandbox>> {
  return HostedSandbox.connect(driverFor(options), { workDir: WORK_DIR, ...options });
}
