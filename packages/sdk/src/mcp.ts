/**
 * Public MCP connection (`loopzero-sdk/mcp`): `connectMcpServer` hands an app a connected client for a server's tools,
 * resources and prompts. `mcpNotifications(connection)` gives access to the notifications the server pushes.
 * `routeMcpNotificationsToAgent` turns those notifications into agent turns, so an MCP server can
 * trigger automation. Nothing is injected into an agent's context; the app decides what to use.
 *
 * @packageDocumentation
 */
import type { InlineSkill } from "./create-skill.js";
import { ConfigurationError, NetworkError } from "./errors.js";
import {
  createMcpClient,
  type McpClient,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
} from "./internal/mcp/client.js";
import type { McpLogLevel, McpNotificationListener } from "./internal/mcp/notifications.js";
import type {
  McpAudioContent,
  McpEmbeddedResourceContent,
  McpImageContent,
  McpResourceLinkContent,
  McpTextContent,
  McpTool,
  McpToolCallContent,
  McpToolCallResult,
} from "./internal/mcp/rpc-helpers.js";
import type { McpImplementationInfo, McpServerConfig } from "./types/mcp.js";

export type {
  McpLogLevel,
  McpNotificationBase,
  McpNotificationListener,
  McpServerNotification,
} from "./internal/mcp/notifications.js";
export {
  describeMcpNotification,
  type McpNotificationRoute,
  type McpNotificationRouteOptions,
  type McpNotificationSource,
  routeMcpNotificationsToAgent,
} from "./mcp-notification-route.js";
export type {
  McpAudioContent,
  McpEmbeddedResourceContent,
  McpImageContent,
  McpImplementationInfo,
  McpResourceLinkContent,
  McpTextContent,
  McpTool,
  McpToolCallContent,
  McpToolCallResult,
};

/** A resource a server publishes. */
export interface McpResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

/** One content block of a resource read: `text` or base64 `blob`. */
export interface McpResourceContents {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

/** A named prompt template a server publishes. */
export interface McpPrompt {
  name: string;
  description?: string;
  arguments?: { name: string; description?: string; required?: boolean }[];
}

/** One message of a rendered prompt. */
export interface McpPromptMessage {
  role: "user" | "assistant";
  content: unknown;
}

/** A connected, initialized MCP server. */
export interface McpConnection {
  /** The protocol revision agreed in `initialize` (the offered one when the server named none). */
  readonly protocolVersion: string;
  /** The name and version the server gave in `initialize`; undefined when it named none. */
  readonly serverInfo?: McpImplementationInfo;
  listTools(): Promise<McpTool[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult>;
  /** Lists every resource, following `nextCursor` until exhausted. */
  listResources(): Promise<McpResource[]>;
  readResource(uri: string): Promise<McpResourceContents[]>;
  /** Lists every prompt, following `nextCursor` until exhausted. */
  listPrompts(): Promise<McpPrompt[]>;
  getPrompt(
    name: string,
    args?: Record<string, string>,
  ): Promise<{ description?: string; messages: McpPromptMessage[] }>;
  close(): Promise<void>;
}

/**
 * The notification side of a connection from {@link connectMcpServer}, returned by
 * {@link mcpNotifications}. Kept apart from {@link McpConnection} so code that implements
 * `McpConnection` itself (a test double, a proxy) keeps compiling.
 */
export interface McpServerNotifications {
  /**
   * Listens for the notifications the server pushes and resolves, once the channel is ready, to a
   * function that stops listening. Over stdio they arrive on the server's stdout. Over http the
   * client opens the server-to-client `GET` stream; a server that answers `405` rejects with
   * `NetworkError` code `mcp_notification_stream_unsupported`. `onStreamLost` is called if an open
   * http stream ends and cannot be reopened (code `mcp_notification_stream_lost`).
   */
  watchNotifications(
    listener: McpNotificationListener,
    options?: { onStreamLost?: (error: NetworkError) => void },
  ): Promise<() => void>;
  /**
   * `resources/subscribe`: asks the server to send `resource_updated` when `uri` changes. Needs
   * `resources.subscribe` in the server's capabilities, else `mcp_capability_missing`.
   */
  subscribeResource(uri: string): Promise<void>;
  /** `resources/unsubscribe`: stops the updates `subscribeResource` asked for. */
  unsubscribeResource(uri: string): Promise<void>;
  /**
   * `logging/setLevel`: the lowest level of `log_message` the server should send. Needs the
   * `logging` capability, else `mcp_capability_missing`.
   */
  setLogLevel(level: McpLogLevel): Promise<void>;
}

type Capability = "resources" | "prompts" | "logging";

function rpcResult(serverName: string, response: unknown): Record<string, unknown> {
  const msg = (response ?? {}) as {
    result?: Record<string, unknown>;
    error?: { message?: string };
  };
  if (msg.error !== undefined) {
    throw new NetworkError(
      `MCP ${serverName} returned an error: ${msg.error.message ?? "unknown error"}`,
      { code: "mcp_rpc_error" },
    );
  }
  return msg.result ?? {};
}

class Connection implements McpConnection, McpServerNotifications {
  constructor(
    private readonly name: string,
    private readonly client: McpClient,
  ) {}

  get protocolVersion(): string {
    return this.client.protocolVersion ?? SUPPORTED_MCP_PROTOCOL_VERSIONS[0];
  }

  get serverInfo(): McpImplementationInfo | undefined {
    return this.client.serverInfo;
  }

  private async rpc(
    capability: Capability,
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (this.client.serverCapabilities?.[capability] === undefined) {
      throw new ConfigurationError(
        `MCP server "${this.name}" does not advertise the ${capability} capability`,
        { code: "mcp_capability_missing" },
      );
    }
    return rpcResult(this.name, await this.client.call?.(method, params));
  }

  private async paged<T>(capability: Capability, method: string, key: string): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | undefined;
    do {
      const result = await this.rpc(capability, method, cursor === undefined ? {} : { cursor });
      items.push(...((result[key] as T[] | undefined) ?? []));
      cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
    } while (cursor !== undefined);
    return items;
  }

  listTools(): Promise<McpTool[]> {
    return this.client.listTools();
  }

  callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    return this.client.callTool(name, args);
  }

  listResources(): Promise<McpResource[]> {
    return this.paged<McpResource>("resources", "resources/list", "resources");
  }

  async readResource(uri: string): Promise<McpResourceContents[]> {
    const result = await this.rpc("resources", "resources/read", { uri });
    return (result.contents as McpResourceContents[] | undefined) ?? [];
  }

  listPrompts(): Promise<McpPrompt[]> {
    return this.paged<McpPrompt>("prompts", "prompts/list", "prompts");
  }

  async getPrompt(
    name: string,
    args?: Record<string, string>,
  ): Promise<{ description?: string; messages: McpPromptMessage[] }> {
    const result = await this.rpc("prompts", "prompts/get", {
      name,
      ...(args === undefined ? {} : { arguments: args }),
    });
    const messages = (result.messages as McpPromptMessage[] | undefined) ?? [];
    return typeof result.description === "string"
      ? { description: result.description, messages }
      : { messages };
  }

  async watchNotifications(
    listener: McpNotificationListener,
    options?: { onStreamLost?: (error: NetworkError) => void },
  ): Promise<() => void> {
    if (this.client.watchNotifications === undefined) {
      throw new ConfigurationError(
        `MCP server "${this.name}" client cannot receive notifications`,
        {
          code: "mcp_capability_missing",
        },
      );
    }
    return this.client.watchNotifications(listener, options?.onStreamLost);
  }

  async subscribeResource(uri: string): Promise<void> {
    this.requireResourceSubscribe();
    await this.rpc("resources", "resources/subscribe", { uri });
  }

  async unsubscribeResource(uri: string): Promise<void> {
    this.requireResourceSubscribe();
    await this.rpc("resources", "resources/unsubscribe", { uri });
  }

  async setLogLevel(level: McpLogLevel): Promise<void> {
    await this.rpc("logging", "logging/setLevel", { level });
  }

  /** `resources/subscribe` is optional inside `resources`: the server opts in with `subscribe: true`. */
  private requireResourceSubscribe(): void {
    const resources = this.client.serverCapabilities?.resources as
      | { subscribe?: unknown }
      | undefined;
    if (resources?.subscribe !== true) {
      throw new ConfigurationError(
        `MCP server "${this.name}" does not advertise resources.subscribe, so it cannot notify resource updates`,
        { code: "mcp_capability_missing" },
      );
    }
  }

  async skills(names?: readonly string[]): Promise<InlineSkill[]> {
    return (await this.client.readSkills?.(names)) ?? [];
  }

  close(): Promise<void> {
    return this.client.close();
  }
}

/**
 * Connects to one MCP server (same timeouts, reconnect, OAuth and env policy as the agent loop) and
 * runs `initialize`. Close the connection when done.
 */
export async function connectMcpServer(
  name: string,
  config: McpServerConfig,
): Promise<McpConnection> {
  const client = createMcpClient(name, config);
  try {
    await client.initialize();
  } catch (err) {
    await client.close().catch(() => undefined);
    throw err;
  }
  return new Connection(name, client);
}

/**
 * The notifications of a connection made by {@link connectMcpServer}: `watchNotifications`,
 * `subscribeResource`, `unsubscribeResource` and `setLogLevel`. A connection that did not come from
 * `connectMcpServer` throws `ConfigurationError` code `mcp_notifications_unavailable`.
 */
export function mcpNotifications(connection: McpConnection): McpServerNotifications {
  if (!(connection instanceof Connection)) {
    throw new ConfigurationError(
      "mcpNotifications: this connection was not created by connectMcpServer, so it has no notification channel",
      { code: "mcp_notifications_unavailable" },
    );
  }
  return connection;
}

/** Options of {@link mcpSkills}. */
export interface McpSkillsOptions {
  /** Read only the skills of these names. Absent: every skill the server publishes. */
  readonly names?: readonly string[];
}

/**
 * The skills an MCP server publishes (the `io.modelcontextprotocol/skills` extension), ready for
 * `skills: { inline }` of an agent. Each `SKILL.md` and the text files in its `references/` are read
 * now and checked against the digest the server listed; its other files are not read. A skill that
 * fails the check is left out with a line on stderr. A server without the extension gives none.
 *
 * Their text reaches the system prompt, so pass only a server you would take instructions from.
 */
export async function mcpSkills(
  connection: McpConnection,
  options: McpSkillsOptions = {},
): Promise<InlineSkill[]> {
  if (!(connection instanceof Connection)) {
    throw new ConfigurationError(
      "mcpSkills: this connection was not created by connectMcpServer, so its skills cannot be read",
      { code: "mcp_skills_unavailable" },
    );
  }
  return connection.skills(options.names);
}
