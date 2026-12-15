import {
  type Client,
  type JSONRPCMessage,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  type StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { ConfigurationError, type NetworkError } from "../../errors.js";
import type { McpHttpServerConfig } from "../../types/mcp.js";
import { BaseMcpClient } from "./base-client.js";
import type { McpClientHooks } from "./elicitation.js";
import { SharedNotificationStream } from "./notification-stream.js";
import { resolveBearer } from "./oauth-bearer.js";
import { isAbortLike, mcpTimeoutError } from "./rpc-helpers.js";
import { ServerLink } from "./server-link.js";
import { httpStatusError, httpTransport } from "./transports.js";

export class HttpMcpClient extends BaseMcpClient<ServerLink<StreamableHTTPClientTransport>> {
  /** The server-to-client `GET` stream of a 2025 server, opened by the first watcher. */
  private readonly stream = new SharedNotificationStream(() => ({
    serverName: this.name,
    url: this.url,
    fetchImpl: this.fetchImpl,
    headers: () => this.streamHeaders(),
    openTimeoutMs: this.timeoutMs,
    // As if the transport had received it: its requests are answered, its notifications heard.
    onMessage: (message) => this.live?.link.receive(message as JSONRPCMessage),
  }));

  constructor(
    name: string,
    config: McpHttpServerConfig,
    private readonly fetchImpl: typeof fetch,
    hooks: McpClientHooks,
  ) {
    super(name, config, hooks);
  }

  private get url(): string {
    return (this.config as McpHttpServerConfig).url;
  }

  protected openLink(): ServerLink<StreamableHTTPClientTransport> {
    const transport = httpTransport({
      url: this.url,
      fetchImpl: this.fetchImpl,
      headers: () => this.configuredHeaders(),
    });
    return new ServerLink(transport, this.hear);
  }

  /** The credential and the headers of the config, which come last and win. */
  private async configuredHeaders(): Promise<Record<string, string>> {
    const { auth, headers } = this.config as McpHttpServerConfig;
    const bearer =
      auth?.oauth === undefined ? undefined : await resolveBearer(this.name, auth, this.url);
    return { ...(bearer === undefined ? {} : { authorization: bearer }), ...headers };
  }

  private async streamHeaders(): Promise<Record<string, string>> {
    const sessionId = this.live?.link.sessionId;
    return {
      ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
      ...(this.protocolVersion === undefined
        ? {}
        : { "mcp-protocol-version": this.protocolVersion }),
      ...(await this.configuredHeaders()),
    };
  }

  override async initialize(): Promise<void> {
    const previous = this.live;
    await this.connect(this.timeoutMs);
    await previous?.client.close();
  }

  protected connection(): Promise<Client> {
    const { live } = this;
    if (live !== undefined) return Promise.resolve(live.client);
    return Promise.reject(
      new ConfigurationError(`MCP ${this.name} is not initialized`, { code: "mcp_not_init" }),
    );
  }

  protected connectionError(error: unknown, timeoutMs: number): unknown {
    if (error instanceof SdkHttpError) return httpStatusError(this.name, error.status);
    const timedOut = error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout;
    return timedOut || isAbortLike(error) ? mcpTimeoutError(this.name, timeoutMs) : error;
  }

  protected override openLegacyStream(onStreamLost?: (error: NetworkError) => void) {
    return this.stream.open(onStreamLost);
  }

  override async close(): Promise<void> {
    this.stream.stop();
    await super.close();
  }
}
