/** The MCP client of a server process, which comes back after the process drops. @internal */

import { type Client, SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import { ConfigurationError, NetworkError } from "../../errors.js";
import type { McpStdioServerConfig } from "../../types/mcp.js";
import { BaseMcpClient } from "./base-client.js";
import { processError } from "./client-errors.js";
import { handshakeAwareTimeout } from "./handshake-timeout.js";
import { mcpTimeoutError, reconnectDelay } from "./rpc-helpers.js";
import { ProcessLink } from "./server-link.js";
import { ServerProcess } from "./transports.js";

/** Reconnect attempts after a drop, before the typed error (#59). */
const MAX_RECONNECT_ATTEMPTS = 2;

export class StdioMcpClient extends BaseMcpClient<ProcessLink<ServerProcess>> {
  /** The process left, or stopped answering, without `close()`: the next request starts it again. */
  private dropped = false;
  /** One reconnect shared by every request that finds the server gone. */
  private reconnecting: Promise<void> | undefined;
  /** The process wrote a message over the size limit. */
  private overflowed = false;

  protected openLink(): ProcessLink<ServerProcess> {
    this.overflowed = false;
    const process = new ServerProcess(this.config as McpStdioServerConfig);
    const link = new ProcessLink(process, this.hear);
    link.onerror = (error) => {
      if (error.message.includes("maximum size")) this.overflowed = true;
    };
    return link;
  }

  /**
   * loopzero#155: nothing to do while the process is live. Under `mcpLifecycle: 'session'` the pool
   * hands the same client back on the next turn, and starting again would orphan a healthy server.
   */
  override async initialize(): Promise<void> {
    if (this.live === undefined) await this.start(this.timeoutMs);
  }

  private async start(timeoutMs: number): Promise<void> {
    // Also when the first connection fails: the next request gets to try again.
    this.dropped = true;
    await this.connect(timeoutMs);
    const started = this.live;
    if (started === undefined) return;
    this.dropped = false;
    const onclose = started.client.onclose;
    started.client.onclose = () => {
      onclose?.();
      if (this.live !== started) return;
      this.live = undefined;
      this.dropped = true;
    };
  }

  protected async connection(): Promise<Client> {
    if (this.live === undefined && this.dropped) {
      this.reconnecting ??= this.reconnect().finally(() => {
        this.reconnecting = undefined;
      });
      await this.reconnecting;
    }
    if (this.live === undefined) {
      throw new ConfigurationError(`MCP ${this.name} is not initialized`, { code: "mcp_not_init" });
    }
    return this.live.client;
  }

  /**
   * A bounded number of attempts with backoff, counted per cycle: after an outage longer than that,
   * the next request starts a new cycle. The handshake gets a floor, because the deadline of a
   * request was never meant to cover starting a process.
   */
  private async reconnect(): Promise<void> {
    let cause: unknown;
    for (let attempt = 0; attempt < MAX_RECONNECT_ATTEMPTS; attempt += 1) {
      await reconnectDelay(attempt);
      try {
        await this.start(
          handshakeAwareTimeout({
            method: "initialize",
            reconnecting: true,
            requestTimeoutMs: this.timeoutMs,
          }),
        );
        return;
      } catch (error) {
        cause = error;
      }
    }
    throw new NetworkError(`MCP ${this.name} reconnect exhausted`, {
      code: "mcp_disconnected",
      cause,
    });
  }

  protected connectionError(error: unknown, timeoutMs: number): unknown {
    if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
      this.giveUpOnServer();
      return mcpTimeoutError(this.name, timeoutMs);
    }
    return processError(this.name, error, this.overflowed);
  }

  override async close(): Promise<void> {
    this.dropped = false;
    await super.close();
  }

  /** A server that missed a deadline is killed, not left to flood stdout (SEC-M0-04). */
  private giveUpOnServer(): void {
    const { live } = this;
    if (live === undefined) return;
    this.live = undefined;
    this.dropped = true;
    live.link.inner.kill();
  }
}
