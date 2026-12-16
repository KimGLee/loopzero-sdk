/** How the official MCP client reaches a server: the transports with this SDK's rules on top. */

import { type FetchLike, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { NetworkError } from "../../errors.js";
import type { McpStdioServerConfig } from "../../types/mcp.js";
import { resolveChildEnv } from "../runtime/lifecycle/env-policy.js";
import { resolveMcpCwd } from "./stdio-cwd.js";

/** Max buffered stdout bytes before a flooding stdio server is torn down (SEC-M0-04). */
const MAX_STDIO_BUFFER_BYTES = 8 * 1024 * 1024;

/** The official stdio transport with the scrubbed environment, the safe `cwd` and a prompt end. */
export class ServerProcess extends StdioClientTransport {
  constructor(config: McpStdioServerConfig) {
    super({
      command: config.command,
      args: config.args ?? [],
      // A relative `cwd` is joined under process.cwd(), so a hostile `.loopzero/mcp.json` cannot
      // point a server process at `../../../etc` (ADR D79-D80).
      cwd: resolveMcpCwd(config.cwd),
      // #54 (F-H1): a third-party server must not inherit host secrets. `config.env` still wins.
      env: definedOnly(resolveChildEnv({ policy: config.envPolicy, overrides: config.env })),
      stderr: "ignore",
      maxBufferSize: MAX_STDIO_BUFFER_BYTES,
    });
  }

  /** The base class waits two seconds for a server to leave by itself before it sends a signal. */
  override close(): Promise<void> {
    this.signal("SIGTERM");
    return super.close();
  }

  /** For a server that stopped answering: it would not act on SIGTERM either. */
  kill(): void {
    this.signal("SIGKILL");
  }

  private signal(signal: "SIGTERM" | "SIGKILL"): void {
    const { pid } = this;
    if (pid === null) return;
    try {
      process.kill(pid, signal);
    } catch (error) {
      // ESRCH: it left between the read of `pid` and the signal.
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

function definedOnly(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/**
 * The official Streamable HTTP transport over `fetchImpl`.
 *
 * The client of a 2025 server opens the server-to-client `GET` stream as soon as it connects. Here
 * that stream belongs to `SharedNotificationStream`, which opens it for the first watcher and tells
 * a refusal apart from a loss, so the one the transport opens is answered as not offered.
 */
export function httpTransport(
  serverUrl: string,
  fetchImpl: FetchLike,
): StreamableHTTPClientTransport {
  return new StreamableHTTPClientTransport(new URL(serverUrl), {
    fetch: async (_url, init) => {
      if (init?.method === "GET" && !new Headers(init.headers).has("last-event-id")) {
        return new Response(null, { status: 405 });
      }
      return fetchImpl(serverUrl, init);
    },
  });
}

/** An HTTP answer that is not a success, whatever the transport made of it. */
export function httpStatusError(serverName: string, status: number): NetworkError {
  return new NetworkError(`MCP ${serverName} returned ${status}`, { code: "mcp_http_error" });
}
