/** The driver that runs a `HostedSandbox` on a Modal Sandbox. */

import { randomUUID } from "node:crypto";
import {
  HostedSandbox,
  type HostedSandboxDriver,
  type HostedSandboxOptions,
  type HostedStreamingOptions,
  SandboxFileTooLargeError,
  shellEscapePosix,
} from "loopzero-sdk/sandbox";
import type { ModalProcess, ModalSandbox } from "./modal-client.js";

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
async function textOf(
  stream: AsyncIterable<string>,
  onChunk: (chunk: string) => void = () => {},
): Promise<string> {
  let text = "";
  try {
    for await (const chunk of stream) {
      text += chunk;
      onChunk(chunk);
    }
  } catch (error) {
    if (!isDeadline(error)) throw error;
  }
  return text;
}

/** `aborted` resolves when `signal` aborts (never, without one); `dispose` stops listening. */
function abortOf(signal: AbortSignal | undefined): {
  aborted: Promise<"aborted">;
  dispose: () => void;
} {
  let onAbort = (): void => {};
  const aborted = new Promise<"aborted">((resolve) => {
    onAbort = () => resolve("aborted");
  });
  if (signal?.aborted) onAbort();
  signal?.addEventListener("abort", onAbort, { once: true });
  return { aborted, dispose: () => signal?.removeEventListener("abort", onAbort) };
}

async function exitOf(process: ModalProcess): Promise<{ exitCode: number; timedOut?: true }> {
  try {
    return { exitCode: await process.wait() };
  } catch (error) {
    if (isDeadline(error)) return { exitCode: 124, timedOut: true };
    throw error;
  }
}

async function assertRunning(sandbox: ModalSandbox): Promise<void> {
  if ((await sandbox.poll()) !== null) throw new SandboxEnded(sandbox.sandboxId);
}

/** Modal's `readBytes`, with its own size limit reported as {@link SandboxFileTooLargeError}. */
async function readOf(sandbox: ModalSandbox, path: string): Promise<Uint8Array> {
  try {
    return await sandbox.filesystem.readBytes(path);
  } catch (error) {
    if (error instanceof Error && error.name === "SandboxFilesystemFileTooLargeError") {
      throw new SandboxFileTooLargeError(path, undefined, undefined, { cause: error });
    }
    await assertRunning(sandbox);
    throw error;
  }
}

function killScript(pidFile: string): string {
  const signalGroupOrPid = 'kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null';
  return `pid=$(cat ${pidFile} 2>/dev/null) && { ${signalGroupOrPid}; }; rm -f ${pidFile}; exit 0`;
}

/**
 * Runs a command and hands over its stdout as it arrives. `modal` 0.12 has no call that stops one
 * command, so the command first writes its pid to a file, and an abort kills that pid's process
 * group (or the pid alone when it leads none) with a second command.
 */
async function runStreamingOf(
  sandbox: ModalSandbox,
  command: string,
  { cwd, env, timeoutMs, onStdout, signal }: HostedStreamingOptions,
) {
  const pidFile = `/tmp/loopzero-exec-${randomUUID()}.pid`;
  const process = await sandbox.exec(
    ["sh", "-c", `echo $$ > ${pidFile}; exec sh -c ${shellEscapePosix(command)}`],
    { workdir: cwd, env: { ...env }, timeoutMs },
  );
  const output = { stdout: "", stderr: "" };
  const finished = Promise.all([
    textOf(process.stdout, (chunk) => {
      output.stdout += chunk;
      onStdout(chunk);
    }),
    textOf(process.stderr, (chunk) => {
      output.stderr += chunk;
    }),
    exitOf(process),
  ]);
  const abort = abortOf(signal);
  const outcome = await Promise.race([finished, abort.aborted]).finally(abort.dispose);
  if (outcome !== "aborted") {
    const [stdout, stderr, exit] = outcome;
    return { stdout, stderr, ...exit };
  }
  // The answer to an aborted command is the output so far; how its streams end after the kill
  // below is not part of it.
  finished.catch(() => {});
  // A command that ended meanwhile has nothing left to kill, so only a failed `exec` is an error.
  const kill = await sandbox.exec(["sh", "-c", killScript(pidFile)], {
    workdir: "/",
    env: {},
    timeoutMs: 30_000,
  });
  await kill.wait();
  return { ...output, exitCode: 137 };
}

function driverFor({ create, fromId }: ModalSandboxOptions): HostedSandboxDriver<ModalSandbox> {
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
    read: readOf,
    runStreaming: runStreamingOf,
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
