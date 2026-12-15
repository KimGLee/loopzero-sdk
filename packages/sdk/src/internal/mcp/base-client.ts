/** What the two MCP clients share: the connection, the requests and what they fail with. @internal */

import { randomUUID } from "node:crypto";
import {
  type Client,
  type ElicitResult,
  ProtocolError,
  SdkError,
  SdkErrorCode,
  type Transport,
} from "@modelcontextprotocol/client";
import type { InlineSkill } from "../../create-skill.js";
import type { NetworkError } from "../../errors.js";
import type {
  McpHttpServerConfig,
  McpImplementationInfo,
  McpStdioServerConfig,
} from "../../types/mcp.js";
import { closedError, isRevisionRefusal, revisionError, rpcError } from "./client-errors.js";
import { type McpClientHooks, runElicitation, supportsElicitation } from "./elicitation.js";
import { DEFAULT_MCP_TIMEOUT_MS } from "./handshake-timeout.js";
import {
  type McpLogLevel,
  type McpNotificationListener,
  NotificationHub,
} from "./notifications.js";
import {
  DEFAULT_CLIENT_INFO,
  isSupportedVersion,
  type McpProtocolVersion,
  MODERN,
  negotiationFor,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
} from "./protocol-version.js";
import type { McpTool, McpToolCallResult } from "./rpc-helpers.js";
import type { ServerLink, StreamListener } from "./server-link.js";
import { readServerSkills } from "./server-skills.js";
import { ANY_RESULT, TASKS_EXTENSION, TaskAwareClient } from "./server-tasks.js";
import { ServerSubscriptions } from "./subscriptions.js";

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
  /** The skills the server publishes through the Skills extension; none when it lacks it. */
  readSkills?(names?: readonly string[]): Promise<InlineSkill[]>;
  /**
   * One long-lived request, whose notifications `onMessage` hears. Settles when the server ends it or
   * `signal` aborts, and rejects with a `ProtocolError` when the server refuses it.
   */
  openStream?(
    method: string,
    params: Record<string, unknown>,
    onMessage: StreamListener,
    signal: AbortSignal,
  ): Promise<void>;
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

/** Where the revision of 2026 keeps the log level, which the older ones set once per session. */
const LOG_LEVEL_KEY = "io.modelcontextprotocol/logLevel";

/** The longest timer of Node. A long-lived request has its own signs of life. */
const NO_TIMEOUT_MS = 2 ** 31 - 1;

const silent = { debug() {}, info() {}, warn() {}, error() {} };

export abstract class BaseMcpClient<TLink extends ServerLink<Transport>> implements McpClient {
  /** The live connection. Undefined before `initialize()`, after `close()` and after a drop. */
  protected live: { client: TaskAwareClient; link: TLink } | undefined;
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

  constructor(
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
    const asks = this.offersElicitation(pinned);
    const client = new TaskAwareClient(
      this.config.clientInfo ?? DEFAULT_CLIENT_INFO,
      {
        ...negotiationFor(pinned, timeoutMs, this.legacyServer),
        capabilities: {
          ...(asks ? { elicitation: {} } : {}),
          ...(this.mayBeModern(pinned) ? { extensions: { [TASKS_EXTENSION]: {} } } : {}),
        },
        logger: silent,
      },
      {
        serverName: this.name,
        signal: () => this.abandoned(),
        ...(asks ? { elicit: this.elicit } : {}),
      },
    );
    // The values were checked against the form the server sent, and the client checks them again.
    if (asks) {
      client.setRequestHandler("elicitation/create", async ({ params }) => {
        return (await this.elicit(params, this.abandoned())) as ElicitResult;
      });
    }
    const closing = this.closing.signal;
    const link = this.openLink();
    this.opening = link;
    try {
      await client.connect(link, { timeout: timeoutMs });
      closing.throwIfAborted();
    } catch (error) {
      await link.close();
      if (closing.aborted) throw closedError(this.name, error);
      if (this.mayBeLegacy(error, pinned)) {
        this.legacyServer = true;
        return this.connect(timeoutMs);
      }
      throw this.handshakeError(error, pinned, timeoutMs);
    }
    this.adopt(client, link);
  }

  /** Make `client` the live connection, and keep only what the server itself said about it. */
  private adopt(client: TaskAwareClient, link: TLink): void {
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

  /** A pinned 2025 revision, and a server known to speak one, has no extensions. */
  private mayBeModern(pinned: McpProtocolVersion | undefined): boolean {
    return pinned === undefined ? !this.legacyServer : pinned === MODERN;
  }

  /** Aborts when the client closes or the run it belongs to is cancelled. */
  private abandoned(): AbortSignal {
    const { signal } = this.hooks;
    const closed = this.closing.signal;
    return signal === undefined ? closed : AbortSignal.any([signal, closed]);
  }

  private readonly elicit = async (params: unknown, signal: AbortSignal): Promise<unknown> => {
    const handler = this.hooks.onElicitation;
    if (handler === undefined) return { action: "cancel" };
    return runElicitation(this.name, handler, params as Record<string, unknown>, signal);
  };

  /** The listeners hear every notification, also the ones the official client keeps to itself. */
  protected readonly hear = (message: unknown): void => {
    this.notifications.deliver(this.name, message);
  };

  private handshakeError(
    error: unknown,
    pinned: McpProtocolVersion | undefined,
    timeoutMs: number,
  ): unknown {
    if (isRevisionRefusal(error)) {
      return revisionError(this.name, pinned ?? SUPPORTED_MCP_PROTOCOL_VERSIONS.join(", "), error);
    }
    if (error instanceof ProtocolError) return rpcError(this.name, error);
    return this.connectionError(error, timeoutMs);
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
      if (closing.aborted) throw closedError(this.name, error);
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
      throw error instanceof ProtocolError ? rpcError(this.name, error) : error;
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

  readSkills(names?: readonly string[]): Promise<InlineSkill[]> {
    return this.request((client, timeout) =>
      readServerSkills(client, this.name, { timeout, ...(names === undefined ? {} : { names }) }),
    );
  }

  async openStream(
    method: string,
    params: Record<string, unknown>,
    onMessage: StreamListener,
    signal: AbortSignal,
  ): Promise<void> {
    await this.request(async (client) => {
      const progressToken = randomUUID();
      const forget = this.live?.link.expectStream(progressToken, onMessage);
      const streamed = { ...params, _meta: { progressToken } };
      try {
        const options = { signal, timeout: NO_TIMEOUT_MS };
        await client.request({ method, params: streamed }, ANY_RESULT, options);
      } catch (error) {
        // The client reports an abort as a missed deadline, for which a server process is killed.
        if (!signal.aborted) throw error;
      } finally {
        forget?.();
      }
    });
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
    // Their cancellation goes out on the connection that closes next.
    await live?.client.tasksLetGo();
    await Promise.all([live?.client.close(), opening?.close()]);
  }
}
