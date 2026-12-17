import type { ModalClient } from "modal";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type EphemeralModalSpec,
  type ModalClientLike,
  withEphemeralModalSandbox,
} from "../src/index.js";
import { fakeModalClient } from "./fake-modal-client.js";

const SPEC: EphemeralModalSpec = {
  app: "studio",
  image: { from: "python:3.12-slim", commands: ["RUN apt-get update", "ENV LANG=C.UTF-8"] },
  lifetimeMs: 60 * 60_000,
};

/** A lock held by one caller at a time per key, in this process. */
function memoryLock() {
  const tails = new Map<string, Promise<void>>();
  const released: string[] = [];
  return {
    released,
    async acquire(key: string) {
      const before = tails.get(key) ?? Promise.resolve();
      let release: () => void = () => {};
      const mine = new Promise<void>((resolve) => {
        release = resolve;
      });
      tails.set(
        key,
        before.then(() => mine),
      );
      await before;
      return {
        release: async () => {
          released.push(key);
          release();
        },
      };
    },
  };
}

describe("withEphemeralModalSandbox", () => {
  it("hands over a working sandbox and terminates it when run resolves", async () => {
    const modal = fakeModalClient();

    const result = await withEphemeralModalSandbox(
      SPEC,
      async (sandbox) => {
        const ran = await sandbox.execute("echo hi");
        return { id: sandbox.sandboxId, stdout: ran.stdout };
      },
      { client: modal.client },
    );

    expect(result.stdout).toBe("hi\n");
    expect(modal.terminated).toEqual([result.id]);
    expect(modal.isRunning(result.id)).toBe(false);
  });

  it("terminates the sandbox when run throws, and rethrows", async () => {
    const modal = fakeModalClient();
    const failure = new Error("film check failed");

    const running = withEphemeralModalSandbox(
      SPEC,
      async () => {
        throw failure;
      },
      { client: modal.client },
    );

    await expect(running).rejects.toBe(failure);
    expect(modal.terminated).toEqual(["sb-1"]);
  });

  it("terminates at once on abort, without waiting for run", async () => {
    const modal = fakeModalClient();
    const controller = new AbortController();
    let finishRun: () => void = () => {};

    const running = withEphemeralModalSandbox(
      SPEC,
      async () => {
        controller.abort(new Error("job cancelled"));
        await new Promise<void>((resolve) => {
          finishRun = resolve;
        });
      },
      { client: modal.client, signal: controller.signal },
    );

    await expect(running).rejects.toThrow("job cancelled");
    expect(modal.terminated).toEqual(["sb-1"]);
    finishRun();
  });

  it("creates nothing for a signal that is already aborted", async () => {
    const modal = fakeModalClient();

    const running = withEphemeralModalSandbox(SPEC, async () => "never", {
      client: modal.client,
      signal: AbortSignal.abort(),
    });

    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect(modal.created).toEqual([]);
  });

  it("passes the spec to Modal, with the network blocked by default", async () => {
    const modal = fakeModalClient();

    const policy = await withEphemeralModalSandbox(
      {
        ...SPEC,
        cpu: 8,
        memoryMiB: 16_384,
        gpu: ["A100-80GB", "H100"],
        idleTimeoutMs: 600_000,
        workdir: "/work",
        env: { LANG: "C.UTF-8" },
        secrets: ["github-token"],
        volumes: { "/state": { name: "studio-state" } },
      },
      async (sandbox) => sandbox.networkPolicy,
      { client: modal.client },
    );

    expect(policy).toEqual({ mode: "none" });
    expect(modal.created).toEqual([
      {
        appName: "studio",
        imageLayers: ["python:3.12-slim", "RUN apt-get update", "ENV LANG=C.UTF-8"],
        params: {
          timeoutMs: 3_600_000,
          idleTimeoutMs: 600_000,
          cpu: 8,
          memoryMiB: 16_384,
          gpu: ["A100-80GB", "H100"],
          workdir: "/work",
          env: { LANG: "C.UTF-8" },
          secrets: [{ name: "github-token" }],
          volumes: { "/state": { name: "studio-state", volumeId: "vo-studio-state" } },
          blockNetwork: true,
        },
      },
    ]);
  });

  it("opens the network only to the listed domains, or fully when asked", async () => {
    const modal = fakeModalClient();
    const run = async () => undefined;

    await withEphemeralModalSandbox(
      { ...SPEC, network: { allowDomains: ["api.openai.com", "*.github.com"] } },
      run,
      { client: modal.client },
    );
    await withEphemeralModalSandbox({ ...SPEC, network: "open" }, run, { client: modal.client });

    expect(modal.created.map((call) => call.params)).toEqual([
      { timeoutMs: 3_600_000, outboundDomainAllowlist: ["api.openai.com", "*.github.com"] },
      { timeoutMs: 3_600_000 },
    ]);
  });

  it("refuses a lifetime or a domain list that cannot work, before creating anything", async () => {
    const modal = fakeModalClient();
    const run = async () => undefined;

    await expect(
      withEphemeralModalSandbox({ ...SPEC, lifetimeMs: 0 }, run, { client: modal.client }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      withEphemeralModalSandbox({ ...SPEC, network: { allowDomains: [] } }, run, {
        client: modal.client,
      }),
    ).rejects.toBeInstanceOf(RangeError);
    expect(modal.created).toEqual([]);
  });

  it("never runs two sandboxes with the same lock key at once", async () => {
    const modal = fakeModalClient();
    const lock = memoryLock();
    const events: string[] = [];
    const job = (name: string) =>
      withEphemeralModalSandbox(
        SPEC,
        async () => {
          events.push(`${name} start`);
          await new Promise((resolve) => setTimeout(resolve, 30));
          events.push(`${name} end`);
        },
        { client: modal.client, lock: { ...lock, key: "shared-login" } },
      );

    await Promise.all([job("a"), job("b")]);

    expect(events).toEqual(["a start", "a end", "b start", "b end"]);
    expect(lock.released).toEqual(["shared-login", "shared-login"]);
    expect(modal.terminated).toEqual(["sb-1", "sb-2"]);
  });

  it("types: lifetimeMs is required and a ModalClient is accepted", () => {
    // @ts-expect-error lifetimeMs is required: Modal's default ends a sandbox after 5 minutes
    const missing: EphemeralModalSpec = { app: "studio", image: { from: "alpine" } };
    expect(missing).toBeDefined();
    expectTypeOf<ModalClient>().toExtend<ModalClientLike>();
  });
});
