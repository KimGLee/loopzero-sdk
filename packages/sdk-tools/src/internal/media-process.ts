/**
 * Runs ffmpeg or ffprobe without a shell and collects stdout as bytes, so raw PCM and JSON come
 * back through the same path. A failure carries the end of stderr, where ffmpeg says what went
 * wrong.
 */
import { spawn } from "node:child_process";

const STDERR_TAIL_CHARS = 1500;
const DEFAULT_TIMEOUT_MS = 600_000;

export class MediaProcessError extends Error {
  override readonly name = "MediaProcessError";
  constructor(
    message: string,
    readonly stderr: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

function tail(chunks: readonly Buffer[]): string {
  return Buffer.concat(chunks).toString("utf8").trim().slice(-STDERR_TAIL_CHARS);
}

export function runMediaProcess(
  command: "ffmpeg" | "ffprobe",
  args: readonly string[],
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (cause) =>
      reject(new MediaProcessError(`${command} could not start: ${cause.message}`, "", { cause })),
    );
    child.on("close", (code, signal) => {
      if (code === 0) return resolve(Buffer.concat(stdout));
      const status = signal ? `signal ${signal}` : `code ${code}`;
      reject(new MediaProcessError(`${command} exited with ${status}`, tail(stderr)));
    });
  });
}
