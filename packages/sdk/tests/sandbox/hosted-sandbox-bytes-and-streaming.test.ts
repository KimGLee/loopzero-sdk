import { describe, expect, it, vi } from "vitest";
import {
  HostedSandbox,
  type HostedSandboxDriver,
  SandboxFileTooLargeError,
  SandboxNotAvailableError,
  SandboxNotSupportedError,
} from "../../src/sandbox/index.js";

class GoneError extends Error {}

/** The start of a PNG file, then every byte value, so a text decode anywhere would change it. */
const PNG_BYTES = Uint8Array.from([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  ...Array.from({ length: 256 }, (_, i) => i),
]);

function baseDriver(files: Map<string, Uint8Array> = new Map()): HostedSandboxDriver<string> {
  return {
    provider: "fake",
    create: async () => "sbx-1",
    find: async (id) => id,
    idOf: (id) => id,
    run: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
    write: async (_id, path, content) => {
      files.set(path, content);
    },
    destroy: async () => {},
    isGone: (error) => error instanceof GoneError,
  };
}

describe("HostedSandbox.readFileBytes", () => {
  it("returns a binary file's bytes unchanged", async () => {
    const files = new Map([["/work/frame.png", PNG_BYTES]]);
    const driver = {
      ...baseDriver(files),
      read: async (_id: string, path: string) => files.get(path) ?? new Uint8Array(),
    };
    const sandbox = await HostedSandbox.connect(driver, { workDir: "/work" });

    const bytes = await sandbox.readFileBytes("frame.png");

    expect(bytes).toEqual(PNG_BYTES);
  });

  it("refuses without a driver read and runs no command in its place", async () => {
    const driver = baseDriver();
    const run = vi.spyOn(driver, "run");
    const sandbox = await HostedSandbox.connect(driver);

    const reading = sandbox.readFileBytes("/tmp/out.mp4");

    await expect(reading).rejects.toBeInstanceOf(SandboxNotSupportedError);
    await expect(reading).rejects.toMatchObject({ code: "sandbox_not_supported" });
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses a file larger than maxBytes and accepts one of exactly maxBytes", async () => {
    const driver = { ...baseDriver(), read: async () => new Uint8Array(11) };
    const sandbox = await HostedSandbox.connect(driver);

    const tooLarge = sandbox.readFileBytes("/tmp/film.mp4", { maxBytes: 10 });

    await expect(tooLarge).rejects.toBeInstanceOf(SandboxFileTooLargeError);
    await expect(tooLarge).rejects.toMatchObject({
      code: "sandbox_file_too_large",
      path: "/tmp/film.mp4",
      maxBytes: 10,
      sizeBytes: 11,
    });
    await expect(sandbox.readFileBytes("/tmp/film.mp4", { maxBytes: 11 })).resolves.toHaveLength(
      11,
    );
  });

  it("reports a sandbox that is gone as not available", async () => {
    const driver = { ...baseDriver(), read: async () => Promise.reject(new GoneError("sbx-1")) };
    const sandbox = await HostedSandbox.connect(driver);

    await expect(sandbox.readFileBytes("/tmp/a")).rejects.toBeInstanceOf(SandboxNotAvailableError);
  });
});

/** A driver whose streaming command sends `chunks` one at a time, then waits for `release`. */
function streamingDriver(chunks: readonly string[]) {
  let release: (exitCode: number) => void = () => {};
  const driver: HostedSandboxDriver<string> = {
    ...baseDriver(),
    async runStreaming(_id, _command, { onStdout, signal }) {
      const exited = new Promise<number>((resolve) => {
        release = resolve;
        signal?.addEventListener("abort", () => resolve(137), { once: true });
      });
      for (const chunk of chunks) onStdout(chunk);
      const exitCode = await exited;
      return { stdout: chunks.join(""), stderr: "", exitCode };
    },
  };
  return { driver, finish: (exitCode: number) => release(exitCode) };
}

describe("HostedSandbox.executeStreaming", () => {
  it("is absent when the driver cannot stream", async () => {
    const sandbox = await HostedSandbox.connect(baseDriver());

    expect(sandbox.executeStreaming).toBeUndefined();
  });

  it("hands over each stdout line in order while the command runs", async () => {
    const { driver, finish } = streamingDriver(["one\r\ntw", "o\n\nthr", "ee"]);
    const sandbox = await HostedSandbox.connect(driver);
    const lines: string[] = [];

    const running = sandbox.executeStreaming?.("make film", { onStdoutLine: (l) => lines.push(l) });
    await vi.waitFor(() => expect(lines).toEqual(["one", "two", ""]));
    finish(0);
    const result = await running;

    expect(lines).toEqual(["one", "two", "", "three"]);
    expect(result).toEqual({
      stdout: "one\r\ntwo\n\nthree",
      stderr: "",
      exitCode: 0,
      timedOut: false,
    });
  });

  it("runs nothing for a signal that is already aborted", async () => {
    const { driver } = streamingDriver(["x\n"]);
    const runStreaming = vi.spyOn(driver, "runStreaming");
    const sandbox = await HostedSandbox.connect(driver);

    const result = await sandbox.executeStreaming?.("make film", { signal: AbortSignal.abort() });

    expect(runStreaming).not.toHaveBeenCalled();
    expect(result).toMatchObject({ exitCode: 130, timedOut: false });
  });

  it("ends an aborted command with the output so far, a nonzero exit and no timeout", async () => {
    const { driver } = streamingDriver(["started\n"]);
    const sandbox = await HostedSandbox.connect(driver);
    const controller = new AbortController();

    const running = sandbox.executeStreaming?.("make film", {
      onStdoutLine: () => controller.abort(),
      signal: controller.signal,
    });
    const result = await running;

    expect(result).toMatchObject({ stdout: "started\n", timedOut: false });
    expect(result?.exitCode).not.toBe(0);
  });

  it("reports a provider timeout as exit 124", async () => {
    const driver: HostedSandboxDriver<string> = {
      ...baseDriver(),
      runStreaming: async () => ({ stdout: "", stderr: "", exitCode: 1, timedOut: true }),
    };
    const sandbox = await HostedSandbox.connect(driver);

    const result = await sandbox.executeStreaming?.("sleep 9", { timeoutMs: 10 });

    expect(result).toMatchObject({ exitCode: 124, timedOut: true });
  });
});
