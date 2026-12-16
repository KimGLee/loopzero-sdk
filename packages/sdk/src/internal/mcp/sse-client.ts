/** The MCP client of a server on the older HTTP+SSE transport (`type: "sse"`). @internal */

import { type Client, SSEClientTransport, SseError } from "@modelcontextprotocol/client";
import { HttpMcpClient } from "./http-client.js";
import { mcpTimeoutError } from "./rpc-helpers.js";
import { ServerLink } from "./server-link.js";
import { httpStatusError } from "./transports.js";

/**
 * A `GET` opens one event stream, whose first event names the endpoint every message is posted to.
 * The answers and the notifications arrive on that stream, so a lost stream ends the session: the
 * next request opens another one.
 */
export class SseMcpClient extends HttpMcpClient {
  /** This transport predates the revision of 2026. */
  protected override legacyServer = true;
  /** The stream ended without `close()`. */
  private dropped = false;
  /** One reconnect shared by every request that finds the stream gone. */
  private reconnecting: Promise<void> | undefined;

  protected override openLink(): ServerLink<SSEClientTransport> {
    const { name, timeoutMs } = this;
    const fetchWithHeaders = this.fetchWithHeaders;
    const transport = new (class extends SSEClientTransport {
      /** The base class waits for the endpoint event without a deadline. */
      override async start(): Promise<void> {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(mcpTimeoutError(name, timeoutMs)), timeoutMs);
        });
        try {
          await Promise.race([super.start(), late]);
        } finally {
          clearTimeout(timer);
        }
      }
    })(new URL(this.url), {
      fetch: async (url, init) => {
        const response = await fetchWithHeaders(url, init);
        if (init?.method === "POST" && !response.ok) throw httpStatusError(name, response.status);
        return response;
      },
    });
    const link = new ServerLink(transport, this.hear);
    link.onerror = (error) => {
      if (error instanceof SseError) void link.close();
    };
    return link;
  }

  override async initialize(): Promise<void> {
    // Also when the first connection fails: the next request gets to try again.
    this.dropped = true;
    await super.initialize();
    const started = this.live;
    if (started === undefined) return;
    this.dropped = false;
    const { onclose } = started.client;
    started.client.onclose = () => {
      onclose?.();
      if (this.live !== started) return;
      this.live = undefined;
      this.dropped = true;
    };
  }

  protected override async connection(): Promise<Client> {
    if (this.live === undefined && this.dropped) {
      this.reconnecting ??= this.initialize().finally(() => {
        this.reconnecting = undefined;
      });
      await this.reconnecting;
    }
    return super.connection();
  }

  protected override connectionError(error: unknown, timeoutMs: number): unknown {
    if (error instanceof SseError && error.code !== undefined) {
      return httpStatusError(this.name, error.code);
    }
    return super.connectionError(error, timeoutMs);
  }

  /** Notifications already arrive on the one stream. */
  protected override openLegacyStream(): Promise<void> {
    return Promise.resolve();
  }

  override async close(): Promise<void> {
    this.dropped = false;
    await super.close();
  }
}
