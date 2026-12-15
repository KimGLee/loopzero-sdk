/**
 * `loopzero-sandbox-cloudflare`: an agent's commands in a Cloudflare container. Cloudflare containers
 * are reached only from a Worker, so this half talks to the one you deploy with
 * `loopzero-sandbox-cloudflare/worker`.
 */

import {
  type HostedCommandResult,
  HostedSandbox,
  type HostedSandboxDriver,
  type HostedSandboxOptions,
} from "loopzero-sdk/sandbox";
import type { ExecAnswer, ExecFailure, ExecRequest } from "./protocol.js";

/** Options of {@link connectCloudflareSandbox}. */
export interface CloudflareSandboxOptions extends HostedSandboxOptions {
  /** Where the Worker answers, such as `https://sandbox.example.workers.dev`. */
  readonly url: string;
  /** The token the Worker was given. */
  readonly token: string;
  /** Replaces the global `fetch`. */
  readonly fetch?: (request: Request) => Promise<Response>;
}

/** The Worker refused a request, or could not run it. */
export class CloudflareSandboxError extends Error {
  override readonly name = "CloudflareSandboxError";
  constructor(
    message: string,
    /** The HTTP status, when the Worker answered with one that is an error. */
    readonly status?: number,
  ) {
    super(message);
  }
}

function driverFor(options: CloudflareSandboxOptions): HostedSandboxDriver<string> {
  const send = options.fetch ?? ((request: Request) => fetch(request));
  const call = async (
    method: string,
    path: string,
    body?: string | Uint8Array<ArrayBuffer>,
  ): Promise<Response> => {
    const request = new Request(new URL(`/sandboxes/${path}`, options.url), {
      method,
      headers: { authorization: `Bearer ${options.token}` },
      ...(body === undefined ? {} : { body }),
    });
    const answer = await send(request);
    if (answer.ok) return answer;
    const why = (await answer.text()) || answer.statusText;
    const message = `the sandbox Worker answered ${String(answer.status)} to ${method}: ${why}`;
    throw new CloudflareSandboxError(message, answer.status);
  };
  return {
    provider: "cloudflare",
    async create() {
      const sandboxId = crypto.randomUUID();
      await call("PUT", sandboxId);
      return sandboxId;
    },
    async find(sandboxId) {
      await call("GET", encodeURIComponent(sandboxId));
      return sandboxId;
    },
    idOf: (sandboxId) => sandboxId,
    async run(sandboxId, command, commandOptions): Promise<HostedCommandResult> {
      const request: ExecRequest = { command, ...commandOptions };
      const answer = await call("POST", `${sandboxId}/exec`, JSON.stringify(request));
      const result = (await answer.json()) as ExecAnswer | ExecFailure;
      if ("error" in result) throw new CloudflareSandboxError(result.error);
      return result;
    },
    async write(sandboxId, path, content) {
      const query = new URLSearchParams({ path });
      await call("PUT", `${sandboxId}/file?${query}`, content as Uint8Array<ArrayBuffer>);
    },
    async destroy(sandboxId) {
      await call("DELETE", sandboxId);
    },
    isGone: (error) => error instanceof CloudflareSandboxError && error.status === 404,
  };
}

/**
 * Starts a container behind your Worker, or reattaches to `sandboxId` while it runs. Pass the result
 * wherever a `SandboxBackend` goes.
 */
export function connectCloudflareSandbox(
  options: CloudflareSandboxOptions,
): Promise<HostedSandbox<string>> {
  return HostedSandbox.connect(driverFor(options), options);
}
