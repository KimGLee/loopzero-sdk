import { setTimeout as sleep } from "node:timers/promises";
import { SandboxFileTooLargeError } from "loopzero-sdk/sandbox";
import { describe, expect, it, vi } from "vitest";
import { connectModalSandbox } from "../src/index.js";
import { fakeModalClient } from "./fake-modal-client.js";

/** The start of a PNG file, then every byte value, so a text decode anywhere would change it. */
const PNG_BYTES = Buffer.from([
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

async function connect(options: { readLimitBytes?: number } = {}) {
  const modal = fakeModalClient(options);
  const app = await modal.client.apps.fromName("tests");
  const image = modal.client.images.fromRegistry("alpine");
  const sandbox = await connectModalSandbox({
    create: () => modal.client.sandboxes.create(app, image),
    fromId: (id) => modal.client.sandboxes.fromId(id),
    workDir: "/work",
  });
  return { modal, sandbox };
}

describe("modal sandbox files", () => {
  it("reads back a binary file unchanged", async () => {
    const { sandbox } = await connect();
    await sandbox.uploadFile("frame.png", PNG_BYTES);

    const bytes = await sandbox.readFileBytes("frame.png");
    await sandbox.dispose();

    expect(Buffer.from(bytes).equals(PNG_BYTES)).toBe(true);
  });

  it("refuses a file above maxBytes", async () => {
    const { sandbox } = await connect();
    await sandbox.uploadFile("/out/film.mp4", Buffer.alloc(2048));

    const reading = sandbox.readFileBytes("/out/film.mp4", { maxBytes: 1024 });

    await expect(reading).rejects.toBeInstanceOf(SandboxFileTooLargeError);
    await expect(reading).rejects.toMatchObject({ maxBytes: 1024, sizeBytes: 2048 });
    await sandbox.dispose();
  });

  it("reports Modal's own read limit as SandboxFileTooLargeError", async () => {
    const { sandbox } = await connect({ readLimitBytes: 100 });
    await sandbox.uploadFile("/out/film.mp4", Buffer.alloc(101));

    const reading = sandbox.readFileBytes("/out/film.mp4");

    await expect(reading).rejects.toBeInstanceOf(SandboxFileTooLargeError);
    await expect(reading).rejects.toMatchObject({
      path: "/out/film.mp4",
      cause: { name: "SandboxFilesystemFileTooLargeError" },
    });
    await sandbox.dispose();
  });
});

describe("modal sandbox streaming", () => {
  it("hands over stdout lines in order while the command runs", async () => {
    const { sandbox } = await connect();
    const lines: string[] = [];

    const running = sandbox.executeStreaming?.(
      "echo one; echo two; while [ ! -f go ]; do sleep 0.05; done; printf three",
      { onStdoutLine: (line) => lines.push(line), timeoutMs: 10_000 },
    );
    await vi.waitFor(() => expect(lines).toEqual(["one", "two"]), { timeout: 5_000 });
    await sandbox.uploadFile("go", "");
    const result = await running;
    await sandbox.dispose();

    expect(lines).toEqual(["one", "two", "three"]);
    expect(result).toEqual({
      stdout: "one\ntwo\nthree",
      stderr: "",
      exitCode: 0,
      timedOut: false,
    });
  });

  it("kills an aborted command and answers with what it printed", async () => {
    const { sandbox } = await connect();
    const controller = new AbortController();
    const startedAt = performance.now();

    const result = await sandbox.executeStreaming?.("echo started; sleep 1; touch survived", {
      onStdoutLine: () => controller.abort(),
      signal: controller.signal,
      timeoutMs: 10_000,
    });
    const answeredInMs = performance.now() - startedAt;
    await sleep(1_500);
    const leftover = await sandbox.execute("ls");
    await sandbox.dispose();

    expect(answeredInMs).toBeLessThan(1_000);
    expect(result).toMatchObject({ stdout: "started\n", timedOut: false });
    expect(result?.exitCode).not.toBe(0);
    expect(leftover.stdout).not.toContain("survived");
  });
});
