/**
 * The lifecycle half of {@link E2BSandbox}: create, reattach, restart and reset an e2b sandbox
 * through the `Sandbox` class of the `e2b` package, which the caller passes in so `e2b` stays out of
 * this package's dependencies.
 *
 * @public
 */

import type { HostedLifecycleDriver } from "./hosted-sandbox.js";

/** The slice of `sandbox.pty` (e2b 2.63.0) that `E2BSandbox.openTerminal` uses. */
export interface E2BPty {
  create(opts: {
    cols: number;
    rows: number;
    onData: (data: Uint8Array) => void | Promise<void>;
    cwd?: string;
    envs?: Record<string, string>;
    timeoutMs?: number;
  }): Promise<{ pid: number; wait(): Promise<{ exitCode: number }> }>;
  sendInput(pid: number, data: Uint8Array): Promise<unknown>;
  resize(pid: number, size: { cols: number; rows: number }): Promise<unknown>;
  kill(pid: number): Promise<unknown>;
}

/** The slice of an `e2b` `Sandbox` that `E2BSandbox` uses. */
export interface E2BSandboxHandle {
  commands: {
    run(
      cmd: string,
      opts?: { cwd?: string; envs?: Record<string, string>; timeoutMs?: number },
    ): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  };
  /** The e2b PTY API. Optional: a handle without it still works, minus `openTerminal`. */
  pty?: E2BPty;
  files: { write(path: string, data: string | ArrayBuffer | Blob): Promise<unknown> };
  kill(): Promise<unknown>;
}

/** An e2b sandbox instance as `Sandbox.create` and `Sandbox.connect` return it. */
export type E2BSandboxInstance = E2BSandboxHandle & { readonly sandboxId: string };

/** The slice of the `e2b` `Sandbox` class (its static methods) that {@link E2BSandbox.connect} uses. */
export interface E2BSandboxClass {
  create(
    templateOrOpts?: string | { apiKey?: string },
    opts?: { apiKey?: string },
  ): Promise<E2BSandboxInstance>;
  connect(sandboxId: string, opts?: { apiKey?: string }): Promise<E2BSandboxInstance>;
}

/** Options for {@link E2BSandbox.connect}. */
export interface E2BConnectOptions {
  /** The `Sandbox` class of the `e2b` package: `import { Sandbox } from "e2b"`. */
  e2b: E2BSandboxClass;
  /** The E2B API key. Passed to every `create` and `connect` call. */
  apiKey: string;
  /** A sandbox to reattach to. Omitted, a new sandbox is created. */
  sandboxId?: string;
  /**
   * What to do when `sandboxId` no longer exists. `best-effort` (the default) creates a new one, so
   * the agent keeps working without the old files; `required` throws {@link SandboxReattachError}
   * and creates nothing.
   */
  reattach?: "best-effort" | "required";
  /** The e2b template to create new sandboxes from. Omitted, e2b's default template. */
  template?: string;
}

/** e2b reports a sandbox that no longer exists under these error names. */
const GONE = new Set(["NotFoundError", "SandboxNotFoundError", "SandboxNotRunningError"]);

function isGone(e: unknown): boolean {
  return e instanceof Error && GONE.has(e.name);
}

/** How the shared lifecycle creates, finds and replaces an e2b sandbox. */
export function e2bLifecycleDriver(
  options: Pick<E2BConnectOptions, "e2b" | "apiKey" | "template">,
): HostedLifecycleDriver<E2BSandboxInstance> {
  const { e2b, apiKey, template } = options;
  return {
    provider: "e2b",
    create: () =>
      template === undefined ? e2b.create({ apiKey }) : e2b.create(template, { apiKey }),
    find: (sandboxId) => e2b.connect(sandboxId, { apiKey }),
    idOf: (instance) => instance.sandboxId,
    destroy: async (instance) => {
      await instance.kill();
    },
    isGone,
  };
}
