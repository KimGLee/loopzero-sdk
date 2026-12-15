/**
 * The `subscriptions/listen` stream of a 2026-07-28 server, which took the place of the `GET` stream
 * and of `resources/subscribe`. One stream per client, opened for the first watcher and opened again
 * with the new list when a resource is added or removed.
 *
 * @internal
 */

import { type Client, type McpSubscription, ProtocolError } from "@modelcontextprotocol/client";
import { NetworkError } from "../../errors.js";
import { StreamLossListeners } from "./notification-stream.js";
import { reconnectDelay } from "./rpc-helpers.js";

/** Attempts to open a lost stream again, before it is reported. */
const MAX_REOPEN_ATTEMPTS = 2;

export class ServerSubscriptions {
  private readonly resources = new Set<string>();
  private readonly lossListeners = new StreamLossListeners();
  private source: { serverName: string; connect: () => Promise<Client> } | undefined;
  private current: McpSubscription | undefined;

  /** Opens the stream, unless it is open. */
  async open(
    serverName: string,
    connect: () => Promise<Client>,
    onLost?: (error: NetworkError) => void,
  ): Promise<void> {
    this.source = { serverName, connect };
    if (this.current === undefined) {
      try {
        await this.listen();
      } catch (cause) {
        throw openError(serverName, cause);
      }
    }
    this.lossListeners.add(onLost);
  }

  async addResource(uri: string): Promise<void> {
    this.resources.add(uri);
    if (this.current !== undefined) await this.listen();
  }

  async removeResource(uri: string): Promise<void> {
    if (this.resources.delete(uri) && this.current !== undefined) await this.listen();
  }

  stop(): void {
    const { current } = this;
    this.current = undefined;
    this.source = undefined;
    this.resources.clear();
    this.lossListeners.clear();
    // The connection ends with it; there is nobody left to hear that this failed.
    void current?.close().catch(() => undefined);
  }

  /** Opens a stream with what is asked for now, and only then ends the one before it. */
  private async listen(): Promise<void> {
    const { source } = this;
    if (source === undefined) return;
    const client = await source.connect();
    const opened = await client.listen({
      toolsListChanged: true,
      promptsListChanged: true,
      resourcesListChanged: true,
      ...(this.resources.size > 0 ? { resourceSubscriptions: [...this.resources] } : {}),
    });
    const previous = this.current;
    this.current = opened;
    void this.watch(opened);
    await previous?.close();
  }

  private async watch(opened: McpSubscription): Promise<void> {
    const reason = await opened.closed;
    if (this.current !== opened || reason === "local") return;
    this.current = undefined;
    let cause: unknown;
    for (let attempt = 0; attempt < MAX_REOPEN_ATTEMPTS; attempt += 1) {
      await reconnectDelay(attempt);
      try {
        await this.listen();
        return;
      } catch (error) {
        cause = error;
      }
    }
    this.reportLost(cause);
  }

  private reportLost(cause: unknown): void {
    if (this.source === undefined) return;
    const error = new NetworkError(`MCP ${this.source.serverName} notification stream was lost`, {
      code: "mcp_notification_stream_lost",
      cause,
    });
    this.lossListeners.report(error);
  }
}

/** The same two codes the `GET` stream of a 2025 server fails with. */
function openError(serverName: string, cause: unknown): NetworkError {
  return cause instanceof ProtocolError
    ? new NetworkError(`MCP ${serverName} does not offer notifications: ${cause.message}`, {
        code: "mcp_notification_stream_unsupported",
        cause,
      })
    : new NetworkError(`MCP ${serverName} notification stream could not be opened`, {
        code: "mcp_notification_stream_failed",
        cause,
      });
}
