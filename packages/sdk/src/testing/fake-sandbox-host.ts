import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A command's result on a {@link FakeSandboxHost}. A killed command exits with 128 plus the signal. */
export interface FakeSandboxResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/**
 * Stands in for a sandbox provider in a test: each sandbox is a temporary directory of this
 * computer, and commands run in `sh`. It isolates nothing, so give it only your own commands.
 */
export interface FakeSandboxHost {
  /** Starts an empty sandbox and returns its id. */
  create(): Promise<string>;
  has(sandboxId: string): boolean;
  run(
    sandboxId: string,
    command: string,
    options: {
      readonly cwd: string;
      readonly env?: Readonly<Record<string, string>>;
      /** Omitted, a command is killed after a minute. */
      readonly timeoutMs?: number;
    },
  ): Promise<FakeSandboxResult>;
  write(sandboxId: string, path: string, content: Uint8Array): Promise<void>;
  destroy(sandboxId: string): Promise<void>;
}

export function createFakeSandboxHost(): FakeSandboxHost {
  const roots = new Map<string, string>();
  let minted = 0;
  const rootOf = (sandboxId: string): string => {
    const root = roots.get(sandboxId);
    if (root === undefined) throw new Error(`no sandbox ${sandboxId}`);
    return root;
  };
  return {
    async create() {
      minted += 1;
      const sandboxId = `sbx-${String(minted)}`;
      roots.set(sandboxId, await mkdtemp(join(tmpdir(), "fake-sandbox-")));
      return sandboxId;
    },
    has: (sandboxId) => roots.has(sandboxId),
    async run(sandboxId, command, { cwd, env, timeoutMs }) {
      const directory = join(rootOf(sandboxId), cwd);
      await mkdir(directory, { recursive: true });
      return await runInShell(command, directory, env ?? {}, timeoutMs);
    },
    async write(sandboxId, path, content) {
      const target = join(rootOf(sandboxId), path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    },
    async destroy(sandboxId) {
      const root = rootOf(sandboxId);
      roots.delete(sandboxId);
      await rm(root, { recursive: true, force: true });
    },
  };
}

function runInShell(
  command: string,
  cwd: string,
  env: Readonly<Record<string, string>>,
  timeoutMs: number | undefined,
): Promise<FakeSandboxResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", command], {
      cwd,
      env: { PATH: process.env.PATH ?? "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
      // A group of its own, so a timeout also ends what the shell started.
      detached: true,
    });
    const timer = setTimeout(() => {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    }, timeoutMs ?? 60_000);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      stdout += text;
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      stderr += text;
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const exitCode = code ?? 128 + (signal === null ? 0 : constants.signals[signal]);
      resolve({ stdout, stderr, exitCode });
    });
  });
}
