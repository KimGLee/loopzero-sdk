/**
 * The lifecycle half of {@link E2BSandbox}: create, reattach, restart and reset an e2b sandbox
 * through the `Sandbox` class of the `e2b` package, which the caller passes in so `e2b` stays out of
 * this package's dependencies.
 *
 * @public
 */

import type { E2BSandboxHandle } from "./e2b-sandbox.js";
import {
  SandboxNotAvailableError,
  SandboxReattachError,
  type SandboxStartResult,
} from "./types.js";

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

/** Creates, finds and replaces the e2b sandbox one {@link E2BSandbox} drives. */
export class E2BLifecycle {
  constructor(private readonly options: E2BConnectOptions) {}

  async create(): Promise<E2BSandboxInstance> {
    const { e2b, apiKey, template } = this.options;
    return template === undefined
      ? await e2b.create({ apiKey })
      : await e2b.create(template, { apiKey });
  }

  /** Reattaches to `sandboxId`, or returns `undefined` when e2b says it is gone. */
  async find(sandboxId: string): Promise<E2BSandboxInstance | undefined> {
    try {
      return await this.options.e2b.connect(sandboxId, { apiKey: this.options.apiKey });
    } catch (e) {
      if (isGone(e)) return undefined;
      throw e;
    }
  }

  /** The first sandbox: reattached when asked and found, else created or refused. */
  async open(): Promise<{ instance: E2BSandboxInstance; start: SandboxStartResult }> {
    const wanted = this.options.sandboxId;
    if (wanted !== undefined) {
      const found = await this.find(wanted);
      if (found !== undefined) {
        return { instance: found, start: { outcome: "connected", sandboxId: found.sandboxId } };
      }
      if (this.options.reattach === "required") {
        throw new SandboxReattachError(wanted, "e2b has no sandbox with that id");
      }
    }
    const created = await this.create();
    return { instance: created, start: { outcome: "created", sandboxId: created.sandboxId } };
  }

  /** The same sandbox again, or {@link SandboxNotAvailableError} when it is gone. */
  async restart(sandboxId: string): Promise<E2BSandboxInstance> {
    const found = await this.find(sandboxId);
    if (found === undefined) {
      throw new SandboxNotAvailableError(`e2b sandbox is not available: ${sandboxId} not found`);
    }
    return found;
  }

  /** Kills `current` (a sandbox already gone is fine) and creates a new one. */
  async replace(current: E2BSandboxHandle): Promise<E2BSandboxInstance> {
    try {
      await current.kill();
    } catch (e) {
      if (!isGone(e)) throw e;
    }
    return await this.create();
  }
}
