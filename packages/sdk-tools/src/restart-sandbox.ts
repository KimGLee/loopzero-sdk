/**
 * `restart_sandbox` — lets the agent get a working sandbox back after the remote one died.
 *
 * It calls the backend's `restart`, which keeps the sandbox and its files. When the backend says the
 * sandbox is gone (`SandboxNotAvailableError`), it calls `reset`, which starts a new, empty one, and
 * says so with `replaced: true` so the model knows its files are gone.
 *
 * Result shape (always a JSON string):
 *   - `{ ok: true, outcome: "connected" | "created", sandboxId, replaced }`
 *   - `{ ok: false, error: "restart_unsupported" }` for a backend without `restart` and `reset`
 */

import type { CustomTool } from "loopzero-sdk";
import { Tool } from "loopzero-sdk";
import type { SandboxBackend, SandboxStartResult } from "loopzero-sdk/sandbox";
import { z } from "zod";

/** Options for {@link createRestartSandboxTool}. */
export interface CreateRestartSandboxToolOptions {
  /** The backend to restart; usually an `E2BSandbox` from `E2BSandbox.connect`. */
  sandbox: Pick<SandboxBackend, "restart" | "reset">;
  /** Name exposed to the model. Defaults to `restart_sandbox`. */
  name?: string;
  /** Description exposed to the model. */
  description?: string;
}

function isGone(e: unknown): boolean {
  return e instanceof Error && (e as { code?: unknown }).code === "sandbox_not_available";
}

async function recover(
  sandbox: CreateRestartSandboxToolOptions["sandbox"],
): Promise<{ start: SandboxStartResult; replaced: boolean } | undefined> {
  const { restart, reset } = sandbox;
  if (restart !== undefined) {
    try {
      return { start: await restart(), replaced: false };
    } catch (e) {
      if (reset === undefined || !isGone(e)) throw e;
    }
  }
  if (reset === undefined) return undefined;
  return { start: await reset(), replaced: true };
}

/**
 * Build the `restart_sandbox` tool for a backend with `restart` and `reset`. A failure other than
 * the sandbox being gone is not caught: it reaches the run like any tool error.
 */
export function createRestartSandboxTool(opts: CreateRestartSandboxToolOptions): CustomTool {
  return Tool.create({
    name: opts.name ?? "restart_sandbox",
    description:
      opts.description ??
      "Restart the sandbox when commands fail because it stopped or is unreachable. Returns " +
        "{ ok, outcome, sandboxId, replaced }. replaced: true means the old sandbox was gone and a " +
        "new, empty one took its place, so files written before are lost.",
    inputSchema: z.object({}),
    handler: async () => {
      const recovered = await recover(opts.sandbox);
      if (recovered === undefined) {
        return JSON.stringify({ ok: false, error: "restart_unsupported" });
      }
      return JSON.stringify({ ok: true, ...recovered.start, replaced: recovered.replaced });
    },
  });
}
