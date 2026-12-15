/**
 * The MCP client of the SDK: the official `@modelcontextprotocol/client` behind this SDK's config,
 * errors and lifecycle.
 *
 * The official client speaks the protocol: revision 2026-07-28, where a connection has no handshake
 * and each request says who sends it, and the 2025 ones, which open with `initialize`. What stays
 * here is what the agent loop relies on and the protocol does not say: typed errors, a server
 * process that comes back after it drops, one deadline per request, and the notification listeners.
 *
 * @internal
 */

import {
  Client,
  type ElicitResult,
  type JSONRPCMessage,
  ProtocolError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  type StreamableHTTPClientTransport,
  type Transport,
  UnsupportedProtocolVersionError,
} from "@modelcontextprotocol/client";
import { z } from "zod";
import { ConfigurationError, NetworkError } from "../../errors.js";
import type {
  McpHttpServerConfig,
  McpImplementationInfo,
  McpServerConfig,
  McpStdioServerConfig,
} from "../../types/mcp.js";
import { type McpClientHooks, runElicitation, supportsElicitation } from "./elicitation.js";
import { DEFAULT_MCP_TIMEOUT_MS, handshakeAwareTimeout } from "./handshake-timeout.js";
import { SharedNotificationStream } from "./notification-stream.js";
import {
  type McpLogLevel,
  type McpNotificationListener,
  NotificationHub,
} from "./notifications.js";
import { resolveBearer } from "./oauth-bearer.js";
import {
  DEFAULT_CLIENT_INFO,
  isSupportedVersion,
  type McpProtocolVersion,
  negotiationFor,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
} from "./protocol-version.js";
import {
  isAbortLike,
  type McpTool,
  type McpToolCallResult,
  mcpTimeoutError,
  reconnectDelay,
} from "./rpc-helpers.js";
import { ProcessLink, ServerLink } from "./server-link.js";
import { ServerSubscriptions } from "./subscriptions.js";
import { withToolFilter } from "./tool-filter.js";
import { httpStatusError, httpTransport, ServerProcess } from "./transports.js";

export type { McpProtocolVersion, McpTool, McpToolCallResult };
export { SUPPORTED_MCP_PROTOCOL_VERSIONS };

export interface McpClient {
  readonly name: string;
  /** `true` when the server's config sets `sequential`: the loop runs its calls one at a time. */
  readonly sequential?: boolean;
  /** The revision agreed with the server; undefined before `initialize()`. */
  readonly protocolVersion?: McpProtocolVersion;
  /** The `capabilities` object the server declared; refreshed on each connection. */
  readonly serverCapabilities?: Record<string, unknown>;
  /** The name and version the server gave; refreshed on each connection. */
  readonly serverInfo?: McpImplementationInfo;
  /** Connects: asks for the server's revision, and runs the handshake the 2025 ones have. */
  initialize(): Promise<void>;
  listTools(): Promise<McpTool[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult>;
  close(): Promise<void>;
  /** One request of any method; resolves to `{ result }` or to the server's `{ error }`. */
  call?(method: string, params: Record<string, unknown>): Promise<unknown>;
  /**
   * Registers a listener for server notifications and resolves to its removal once the channel is
   * ready: at once over stdio, after the server accepted the stream over http (a `405` rejects with
   * `mcp_notification_stream_unsupported`). `onStreamLost` hears a stream that could not be
   * reopened.
   */
  watchNotifications?(
    listener: McpNotificationListener,
    onStreamLost?: (error: NetworkError) => void,
  ): Promise<() => void>;
}

export function createMcpClient(
  name: string,
  config: McpServerConfig,
  fetchImpl: typeof fetch = fetch,
  hooks: McpClientHooks = {},
): McpClient {
  const client: McpClient = isStdio(config)
    ? new StdioMcpClient(name, config, hooks)
    : new HttpMcpClient(name, config as McpHttpServerConfig, fetchImpl, hooks);
  return withToolFilter(client, name, config.tools);
}

function isStdio(config: McpServerConfig): config is McpStdioServerConfig {
  if ((config as { type?: string }).type === "stdio") return true;
  return "command" in config && typeof (config as { command?: unknown }).command === "string";
}

/** Reconnect attempts after a drop, before the typed error (#59). */
const MAX_RECONNECT_ATTEMPTS = 2;

const ANY_RESULT = z.looseObject({});

/** Where the revision of 2026 keeps the log level, which the older ones set once per session. */
const LOG_LEVEL_KEY = "io.modelcontextprotocol/logLevel";

const silent = { debug() {}, info() {}, warn() {}, error() {} };

abstract class BaseMcpClient<TLink extends ServerLink<Transport>> implements McpClient {
  /** The live connection. Undefined before `initialize()`, after `close()` and after a drop. */
  protected live: { client: Client; link: TLink } | undefined;
  /** The connection being made, for a `close()` that does not wait for it. */
  private opening: TLink | undefined;
  /** Listeners of server notifications; they survive a reconnect and are cleared by `close()`. */
  protected readonly notifications = new NotificationHub();
  /** What the watchers of a 2026 server asked it to send. */
  protected readonly subscriptions = new ServerSubscriptions();
  private logLevel: McpLogLevel | undefined;
  /** Aborts an open elicitation when the client closes. */
  private closing = new AbortController();

  protocolVersion: McpProtocolVersion | undefined;
  serverCapabilities: Record<string, unknown> | undefined;
  serverInfo: McpImplementationInfo | undefined;

  protected constructor(
    readonly name: string,
    protected readonly config: McpStdioServerConfig | McpHttpServerConfig,
    private readonly hooks: McpClientHooks,
  ) {}

  get sequential(): boolean {
    return this.config.sequential === true;
  }

  protected get timeoutMs(): number {
    return this.config.requestTimeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
  }

  abstract initialize(): Promise<void>;
  protected abstract openLink(): TLink;
  /** The connection a request runs on; a dropped one is brought back first. */
  protected abstract connection(): Promise<Client>;
  /** What a request that failed for a reason of the connection rejects with. */
  protected abstract connectionError(error: unknown, timeoutMs: number): unknown;

  /** Set once a server answered as one of 2025, so the next connection does not ask again. */
  protected legacyServer = false;

  /** Connect a new official client and take over what it learned about the server. */
  protected async connect(timeoutMs: number): Promise<void> {
    this.protocolVersion = undefined;
    this.serverCapabilities = undefined;
    this.serverInfo = undefined;
    const pinned = this.config.protocolVersion;
    const client = new Client(this.config.clientInfo ?? DEFAULT_CLIENT_INFO, {
      ...negotiationFor(pinned, timeoutMs, this.legacyServer),
      capabilities: this.offersElicitation(pinned) ? { elicitation: {} } : {},
      logger: silent,
    });
    if (this.offersElicitation(pinned)) this.answerElicitations(client);
    const closing = this.closing.signal;
    const link = this.openLink();
    this.opening = link;
    try {
      await client.connect(link, { timeout: timeoutMs });
      closing.throwIfAborted();
    } catch (error) {
      await link.close();
      if (closing.aborted) throw this.closedError(error);
      if (this.mayBeLegacy(error, pinned)) {
        this.legacyServer = true;
        return this.connect(timeoutMs);
      }
      throw this.handshakeError(error, pinned, timeoutMs);
    }
    this.adopt(client, link);
  }

  /** Make `client` the live connection, and keep only what the server itself said about it. */
  private adopt(client: Client, link: TLink): void {
    this.opening = undefined;
    this.live = { client, link };
    this.legacyServer = client.getProtocolEra() === "legacy";
    const version = client.getNegotiatedProtocolVersion();
    if (isSupportedVersion(version) && !link.omitted.has("protocolVersion")) {
      this.protocolVersion = version;
    }
    this.serverCapabilities = client.getServerCapabilities() ?? {};
    if (!link.omitted.has("serverInfo")) this.serverInfo = client.getServerVersion();
  }

  /**
   * The question about the revision ended the connection or got an answer that is no JSON-RPC. Some
   * servers of 2025 exit on any message before `initialize`, so they get a connection without it.
   */
  private mayBeLegacy(error: unknown, pinned: McpProtocolVersion | undefined): boolean {
    const undecided = error instanceof SdkError && error.code === SdkErrorCode.EraNegotiationFailed;
    return undecided && pinned === undefined && !this.legacyServer;
  }

  /** Declared only with a handler and a revision that has it, so no server waits on a mute client. */
  private offersElicitation(pinned: McpProtocolVersion | undefined): boolean {
    const { onElicitation } = this.hooks;
    return onElicitation !== undefined && (pinned === undefined || supportsElicitation(pinned));
  }

  private answerElicitations(client: Client): void {
    const handler = this.hooks.onElicitation;
    if (handler === undefined) return;
    client.setRequestHandler("elicitation/create", async (request) => {
      const closed = this.closing.signal;
      const { signal } = this.hooks;
      const answer = await runElicitation(
        this.name,
        handler,
        request.params,
        signal === undefined ? closed : AbortSignal.any([signal, closed]),
      );
      // The values were checked against the form the server sent, and the client checks them again.
      return answer as ElicitResult;
    });
  }

  /** The listeners hear every notification, also the ones the official client keeps to itself. */
  protected readonly hear = (message: unknown): void => {
    this.notifications.deliver(this.name, message);
  };

  private rpcError(error: ProtocolError): NetworkError {
    return new NetworkError(`MCP ${this.name} returned an error: ${error.message}`, {
      code: "mcp_rpc_error",
      cause: error,
    });
  }

  private closedError(cause: unknown): NetworkError {
    return new NetworkError(`MCP ${this.name} closed`, { code: "mcp_closed", cause });
  }

  private handshakeError(
    error: unknown,
    pinned: McpProtocolVersion | undefined,
    timeoutMs: number,
  ): unknown {
    const refused =
      (error instanceof SdkError && error.code === SdkErrorCode.EraNegotiationFailed) ||
      error instanceof UnsupportedProtocolVersionError ||
      (error instanceof Error && error.message.startsWith("Server's protocol version is not"));
    if (error instanceof ProtocolError && !refused) return this.rpcError(error);
    if (!refused) return this.connectionError(error, timeoutMs);
    const offered = pinned ?? SUPPORTED_MCP_PROTOCOL_VERSIONS.join(", ");
    return new NetworkError(
      `MCP ${this.name} does not speak a protocol version this client offered (${offered}): ${(error as Error).message}`,
      { code: "mcp_protocol_unsupported", cause: error },
    );
  }

  /** Run `send` on the live connection, with its failures as this SDK's errors. */
  private async request<T>(send: (client: Client, timeout: number) => Promise<T>): Promise<T> {
    const closing = this.closing.signal;
    const client = await this.connection();
    const timeout = this.timeoutMs;
    try {
      return await send(client, timeout);
    } catch (error) {
      // The server answered, with a refusal: the connection is fine.
      if (error instanceof ProtocolError) throw error;
      if (closing.aborted) throw this.closedError(error);
      throw this.connectionError(error, timeout);
    }
  }

  private get modern(): boolean {
    return this.live?.client.getProtocolEra() === "modern";
  }

  /** The params with the log level, which a 2026 server reads from each request. */
  private withLogLevel(params: Record<string, unknown>): Record<string, unknown> {
    if (!this.modern || this.logLevel === undefined) return params;
    return {
      ...params,
      _meta: { [LOG_LEVEL_KEY]: this.logLevel, ...(params._meta as object | undefined) },
    };
  }

  /** One request whose answer is taken as the server wrote it. */
  private send(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request((client, timeout) =>
      client.request({ method, params: this.withLogLevel(params) }, ANY_RESULT, { timeout }),
    );
  }

  async listTools(): Promise<McpTool[]> {
    // Through `listTools` of the official client, a 2026 server gets the headers its tools ask for
    // on each call. For the older ones it would also refuse a list that omits a field.
    try {
      const { tools } = this.modern
        ? await this.request((client, timeout) =>
            client.listTools(undefined, { timeout, cacheMode: "refresh" }),
          )
        : await this.send("tools/list", {});
      return (tools as McpTool[] | undefined) ?? [];
    } catch (error) {
      throw error instanceof ProtocolError ? this.rpcError(error) : error;
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    const params = { name, arguments: args };
    try {
      const result = this.modern
        ? await this.request((client, timeout) =>
            client.callTool(this.withLogLevel(params) as typeof params, { timeout }),
          )
        : await this.send("tools/call", params);
      return result as unknown as McpToolCallResult;
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      // The server refused the call. The model reads why, and may correct it.
      return { content: [{ type: "text", text: error.message }], isError: true };
    }
  }

  async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    try {
      if (this.modern && (await this.subscribeModern(method, params))) return { result: {} };
      return { result: await this.send(method, params) };
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      const { code, message, data } = error;
      return { error: { code, message, ...(data !== undefined ? { data } : {}) } };
    }
  }

  /**
   * The three methods revision 2026-07-28 dropped, done its way: a subscription is part of the
   * `subscriptions/listen` stream, and the log level goes with each request.
   */
  private async subscribeModern(method: string, params: Record<string, unknown>): Promise<boolean> {
    switch (method) {
      case "resources/subscribe":
        await this.subscriptions.addResource(String(params.uri));
        return true;
      case "resources/unsubscribe":
        await this.subscriptions.removeResource(String(params.uri));
        return true;
      case "logging/setLevel":
        this.logLevel = params.level as McpLogLevel;
        return true;
      default:
        return false;
    }
  }

  watchNotifications(
    listener: McpNotificationListener,
    onStreamLost?: (error: NetworkError) => void,
  ): Promise<() => void> {
    return this.notifications.watch(listener, async () => {
      if (!this.modern) return this.openLegacyStream(onStreamLost);
      const { name } = this;
      await this.subscriptions.open(name, () => this.connection(), onStreamLost);
    });
  }

  /** Makes sure a 2025 server's notifications can arrive. Over stdio they already do. */
  protected openLegacyStream(_onStreamLost?: (error: NetworkError) => void): Promise<void> {
    return Promise.resolve();
  }

  async close(): Promise<void> {
    this.closing.abort();
    this.closing = new AbortController();
    this.notifications.clear();
    this.subscriptions.stop();
    const { live, opening } = this;
    this.live = undefined;
    this.opening = undefined;
    await Promise.all([live?.client.close(), opening?.close()]);
  }
}

class StdioMcpClient extends BaseMcpClient<ProcessLink<ServerProcess>> {
  /** The process left, or stopped answering, without `close()`: the next request starts it again. */
  private dropped = false;
  /** One reconnect shared by every request that finds the server gone. */
  private reconnecting: Promise<void> | undefined;
  private lastFailure: "crashed" | "overflow" | undefined;

  constructor(name: string, config: McpStdioServerConfig, hooks: McpClientHooks) {
    super(name, config, hooks);
  }

  protected openLink(): ProcessLink<ServerProcess> {
    this.lastFailure = undefined;
    const process = new ServerProcess(this.config as McpStdioServerConfig);
    const link = new ProcessLink(process, this.hear);
    link.onerror = (error) => {
      if (error.message.includes("maximum size")) this.lastFailure = "overflow";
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
    if (isSpawnError(error)) {
      return new NetworkError(`MCP ${this.name} process could not be started: ${error.message}`, {
        code: "mcp_crashed",
        cause: error,
      });
    }
    if (!(error instanceof SdkError)) return error;
    if (error.code === SdkErrorCode.RequestTimeout) {
      this.giveUpOnServer();
      return mcpTimeoutError(this.name, timeoutMs);
    }
    if (this.lastFailure === "overflow") {
      return new NetworkError(`MCP ${this.name} exceeded stdout buffer limit`, {
        code: "mcp_buffer_overflow",
      });
    }
    const gone = [
      SdkErrorCode.ConnectionClosed,
      SdkErrorCode.NotConnected,
      SdkErrorCode.SendFailed,
    ];
    if (!gone.includes(error.code)) return error;
    return new NetworkError(`MCP ${this.name} disconnected`, {
      code: "mcp_disconnected",
      cause: error,
    });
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

function isSpawnError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error && (error as NodeJS.ErrnoException).syscall?.startsWith("spawn") === true
  );
}

class HttpMcpClient extends BaseMcpClient<ServerLink<StreamableHTTPClientTransport>> {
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
