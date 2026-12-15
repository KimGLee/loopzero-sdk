// Server-to-client notifications (JSON-RPC messages with a `method` and no `id`), parsed into a
// typed union. The kinds are the ones the MCP revisions this client negotiates define
// (2024-11-05 to 2026-07-28); anything else arrives as `other` with its raw params, so an
// experimental notification is visible rather than dropped.

import { diag } from "../diagnostics.js";

/**
 * Log severity of an MCP `notifications/message` (RFC 5424 levels, as the spec names them).
 *
 * @public
 */
export type McpLogLevel =
  | "debug"
  | "info"
  | "notice"
  | "warning"
  | "error"
  | "critical"
  | "alert"
  | "emergency";

const LOG_LEVELS: readonly McpLogLevel[] = [
  "debug",
  "info",
  "notice",
  "warning",
  "error",
  "critical",
  "alert",
  "emergency",
];

/** Fields every notification carries. @public */
export interface McpNotificationBase {
  /** The configured name of the server that sent it. */
  readonly serverName: string;
  /** The JSON-RPC method as sent, for example `notifications/resources/updated`. */
  readonly method: string;
}

/**
 * One notification an MCP server pushed, narrowed by `kind`:
 *
 * - `resource_updated`: a resource the client subscribed to (`subscribeResource`) changed.
 * - `resource_list_changed`, `tool_list_changed`, `prompt_list_changed`: the server's list changed.
 * - `log_message`: a log record (`logging/setLevel` sets the minimum level the server sends).
 * - `progress`: progress of a request that carried a progress token.
 * - `cancelled`: the server cancelled a request it had sent.
 * - `other`: any other method, or a known one whose params did not have the required shape.
 *
 * @public
 */
export type McpServerNotification =
  | (McpNotificationBase & { readonly kind: "resource_updated"; readonly uri: string })
  | (McpNotificationBase & { readonly kind: "resource_list_changed" })
  | (McpNotificationBase & { readonly kind: "tool_list_changed" })
  | (McpNotificationBase & { readonly kind: "prompt_list_changed" })
  | (McpNotificationBase & {
      readonly kind: "log_message";
      readonly level: McpLogLevel;
      readonly logger?: string;
      readonly data: unknown;
    })
  | (McpNotificationBase & {
      readonly kind: "progress";
      readonly progressToken: string | number;
      readonly progress: number;
      readonly total?: number;
      readonly message?: string;
    })
  | (McpNotificationBase & {
      readonly kind: "cancelled";
      readonly requestId: string | number;
      readonly reason?: string;
    })
  | (McpNotificationBase & { readonly kind: "other"; readonly params: unknown });

/**
 * Receives server notifications. A listener that throws or rejects is reported on the diagnostics
 * channel; it never breaks the transport or the other listeners.
 *
 * @public
 */
export type McpNotificationListener = (notification: McpServerNotification) => void | Promise<void>;

type Params = Record<string, unknown>;

function isTokenOrId(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

function parseLog(base: McpNotificationBase, p: Params): McpServerNotification | undefined {
  if (!LOG_LEVELS.includes(p.level as McpLogLevel) || !("data" in p)) return undefined;
  return {
    ...base,
    kind: "log_message",
    level: p.level as McpLogLevel,
    data: p.data,
    ...(typeof p.logger === "string" ? { logger: p.logger } : {}),
  };
}

function parseProgress(base: McpNotificationBase, p: Params): McpServerNotification | undefined {
  if (!isTokenOrId(p.progressToken) || typeof p.progress !== "number") return undefined;
  return {
    ...base,
    kind: "progress",
    progressToken: p.progressToken,
    progress: p.progress,
    ...(typeof p.total === "number" ? { total: p.total } : {}),
    ...(typeof p.message === "string" ? { message: p.message } : {}),
  };
}

function parseCancelled(base: McpNotificationBase, p: Params): McpServerNotification | undefined {
  if (!isTokenOrId(p.requestId)) return undefined;
  return {
    ...base,
    kind: "cancelled",
    requestId: p.requestId,
    ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
  };
}

function parseKnown(base: McpNotificationBase, p: Params): McpServerNotification | undefined {
  switch (base.method) {
    case "notifications/resources/updated":
      return typeof p.uri === "string"
        ? { ...base, kind: "resource_updated", uri: p.uri }
        : undefined;
    case "notifications/resources/list_changed":
      return { ...base, kind: "resource_list_changed" };
    case "notifications/tools/list_changed":
      return { ...base, kind: "tool_list_changed" };
    case "notifications/prompts/list_changed":
      return { ...base, kind: "prompt_list_changed" };
    case "notifications/message":
      return parseLog(base, p);
    case "notifications/progress":
      return parseProgress(base, p);
    case "notifications/cancelled":
      return parseCancelled(base, p);
    default:
      return undefined;
  }
}

const KNOWN_METHODS = new Set([
  "notifications/resources/updated",
  "notifications/resources/list_changed",
  "notifications/tools/list_changed",
  "notifications/prompts/list_changed",
  "notifications/message",
  "notifications/progress",
  "notifications/cancelled",
]);

/**
 * Parses one JSON-RPC message from a server. Returns `undefined` when it is not a notification
 * (it has an `id`, or no `method`). A known method with malformed params becomes `other` and is
 * reported, because the server broke the spec and the application should still see the message.
 *
 * @internal
 */
export function parseServerNotification(
  serverName: string,
  message: unknown,
): McpServerNotification | undefined {
  const m = message as { id?: unknown; method?: unknown; params?: unknown } | null;
  if (m === null || typeof m !== "object" || typeof m.method !== "string") return undefined;
  if (m.id !== undefined) return undefined;
  const base: McpNotificationBase = { serverName, method: m.method };
  const params = typeof m.params === "object" && m.params !== null ? (m.params as Params) : {};
  const known = parseKnown(base, params);
  if (known !== undefined) return known;
  if (KNOWN_METHODS.has(m.method)) {
    diag(
      `[loopzero-sdk] MCP ${serverName} sent ${m.method} with params that do not match the spec; delivered as kind "other"\n`,
    );
  }
  return { ...base, kind: "other", params: m.params };
}

/**
 * The listeners of one client. Delivery is synchronous fan-out; each listener's own failure is
 * contained and reported, so one bad subscriber cannot starve the rest.
 *
 * @internal
 */
export class NotificationHub {
  private readonly listeners = new Set<McpNotificationListener>();

  get size(): number {
    return this.listeners.size;
  }

  add(listener: McpNotificationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  clear(): void {
    this.listeners.clear();
  }

  /**
   * Adds `listener`, then runs `open` (whatever makes notifications reach the client). Resolves to
   * the listener's removal; when `open` rejects the listener is removed and the error rethrown.
   */
  async watch(listener: McpNotificationListener, open: () => Promise<void>): Promise<() => void> {
    const remove = this.add(listener);
    try {
      await open();
    } catch (error) {
      remove();
      throw error;
    }
    return remove;
  }

  /** Parses `message` and hands it to every listener. Returns true when it was a notification. */
  deliver(serverName: string, message: unknown): boolean {
    const notification = parseServerNotification(serverName, message);
    if (notification === undefined) return false;
    for (const listener of [...this.listeners]) {
      try {
        Promise.resolve(listener(notification)).catch((error: unknown) =>
          reportListenerFailure(serverName, notification.method, error),
        );
      } catch (error) {
        reportListenerFailure(serverName, notification.method, error);
      }
    }
    return true;
  }
}

function reportListenerFailure(serverName: string, method: string, error: unknown): void {
  const text = error instanceof Error ? error.message : String(error);
  diag(`[loopzero-sdk] MCP ${serverName} notification listener failed on ${method}: ${text}\n`);
}
