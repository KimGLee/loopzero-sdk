/**
 * Published as `loopzero-sdk/mcp-events`.
 *
 * Events from an MCP server that offers the Events extension (SEP-3415,
 * `io.modelcontextprotocol/events`, and the same profile as ChatGPT's MCP Events).
 *
 * `watch` follows one event by push or poll, from a position the app stores. `subscribe` takes
 * webhook deliveries: the client starts a local HTTP receiver and, for each event name, sends
 * `events/subscribe { name, arguments, delivery: { mode: "webhook", url, secret } }` with a fresh
 * `whsec_` secret. While that call is open the server POSTs a signed
 * `{ type: "verification", challenge }` to the callback, which the receiver answers with
 * `{ challenge }`. Every later POST is one event, `{ eventId, name, timestamp, data, cursor }`,
 * signed with Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`) and
 * naming its subscription in `X-MCP-Subscription-Id`. The receiver checks the signature over the
 * raw body and the timestamp (5 minutes either way), drops a repeated `webhook-id`, and hands the
 * rest to `onEvent`. A subscription is renewed before the `refreshBefore` the server granted.
 *
 * Spec read on 2026-12-06 and 2026-12-15: https://modelcontextprotocol.io/seps/3415-events-extension
 * and https://developers.openai.com/plugins/build/mcp-events. The wire shapes of the webhook tests
 * were recorded from `mcp-webhook-events` 0.2.0, a server on the official Python SDK; those of poll
 * and push are the examples of the specification.
 *
 * Not covered: replay cursors in webhook delivery.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ProtocolError } from "@modelcontextprotocol/client";
import { ConfigurationError, NetworkError } from "./errors.js";
import { createMcpClient, type McpClient } from "./internal/mcp/client.js";
import { cursorKey, fileCursors, memoryCursors } from "./internal/mcp/event-cursors.js";
import {
  EventFeed,
  type EventFeedConnection,
  eventRefusal,
  type McpEventCursorStore,
  type McpEventOccurrence,
} from "./internal/mcp/event-feed.js";
import { EventHeaders } from "./internal/mcp/event-headers.js";
import {
  MCP_EVENT_SUBSCRIPTION_HEADER,
  type McpEventCallback,
  type McpEventDelivery,
  receiveMcpEvent,
} from "./internal/mcp/event-receiver.js";
import { createMcpEventSecret } from "./internal/mcp/event-signatures.js";
import { boundFetch } from "./internal/runtime-fetch.js";
import type { McpServerConfig } from "./types/mcp.js";

export {
  createMcpEventSecret,
  MCP_EVENT_SIGNATURE_HEADER,
  MCP_EVENT_TIMESTAMP_TOLERANCE_SECONDS,
  type McpEventSignatureHeaders,
  type McpEventWebhookCheck,
  signMcpEvent,
  signMcpEventWebhook,
  verifyMcpEventSignature,
  verifyMcpEventWebhook,
} from "./internal/mcp/event-signatures.js";
export type { McpEventCursorStore, McpEventOccurrence };
export { MCP_EVENT_SUBSCRIPTION_HEADER, type McpEventDelivery };

/** Renew this long before `refreshBefore`, or a tenth of the time left when that is shorter. */
const REFRESH_MARGIN_MS = 10 * 60 * 1000;
/** The shortest wait before a renewal, and the wait before retrying a failed one. */
const MIN_REFRESH_DELAY_MS = 30 * 1000;
/** `setTimeout` takes at most a signed 32-bit number of milliseconds. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Options for `createMcpEventSubscriber`. */
export interface McpEventSubscriberOptions {
  /** The MCP server. */
  server: McpServerConfig;
  /** Name used in errors and in the stored positions of `watch`. Default `"mcp-events"`. */
  name?: string;
  /**
   * Public origin the MCP server can reach the receiver at (e.g. `https://hooks.example.com`).
   * A server that follows the extension accepts only HTTPS callbacks on public addresses.
   * Default: `http://127.0.0.1:<port>`.
   */
  callbackOrigin?: string;
  /** Interface the receiver binds to. Default `127.0.0.1`. */
  host?: string;
  /** Port the receiver binds to. Default 0 (ephemeral). */
  port?: number;
  /** Injected fetch for the MCP transport. */
  fetch?: typeof fetch;
}

/** Options for `McpEventSubscriber.subscribe`. */
export interface McpEventSubscribeOptions {
  /**
   * Event names to subscribe to, one subscription each. Omitted: every event the server lists
   * (`events/list`) with webhook delivery.
   */
  events?: string[];
  /** The `arguments` sent with each subscription, checked by the server against the event's `inputSchema`. Default `{}`. */
  arguments?: Record<string, unknown>;
  /** Called for each authenticated delivery. */
  onEvent: (delivery: McpEventDelivery) => void | Promise<void>;
  /** Called when renewing a subscription fails; it is retried until its grant runs out. */
  onError?: (error: Error) => void;
}

/** Options for `McpEventSubscriber.watch`. */
export interface McpEventWatchOptions {
  /** The event name, one of those the server lists. */
  event: string;
  /** Checked by the server against the event's `inputSchema`. Default `{}`. */
  arguments?: Record<string, unknown>;
  /** Default: push when the event offers it, else poll. */
  delivery?: "push" | "poll";
  /**
   * Keeps the position between restarts, for example `createFileMcpEventCursors(path)`. Without one
   * the position lives in memory, and a restart begins at the events of that moment.
   */
  cursors?: McpEventCursorStore;
  /** After a long stop, skip events older than this. `onGap` says that some were skipped. */
  maxAgeMs?: number;
  /** The shortest wait between polls, whatever the server suggests. Default 1000. */
  minPollMs?: number;
  /**
   * Called for one event at a time, in order. The position moves on when it returns, so an event may
   * come again after a crash: recognise it by `eventId`. One it rejects three times is reported to
   * `onError` and passed over.
   */
  onEvent: (event: McpEventOccurrence) => void | Promise<void>;
  /** The server could not continue from the stored position, so events were skipped. */
  onGap?: () => void;
  /**
   * A failure the watch recovers from by itself, or, with code `mcp_event_subscription_ended`, its
   * end.
   */
  onError?: (error: Error) => void;
}

/** A running watch. */
export interface McpEventWatch {
  readonly event: string;
  readonly delivery: "push" | "poll";
  /** Stops it, after the `onEvent` in progress, and keeps the stored position. */
  close(): Promise<void>;
}

/**
 * Keeps the positions of `watch` in one JSON file. For one process: several need a store of their
 * own over a database.
 */
export function createFileMcpEventCursors(path: string): McpEventCursorStore {
  return fileCursors(path);
}

/** One event subscription the server granted. */
export interface McpEventSubscriptionGrant {
  name: string;
  /** The id the server derived for it. */
  id: string;
  /** When it has to be renewed, as the server said; `undefined` for no expiry. */
  refreshBefore: string | undefined;
}

/** Live subscriptions; call `unsubscribe()` to stop receiving deliveries. */
export interface McpEventSubscription {
  /**
   * Id of the first subscription granted.
   *
   * @deprecated The server grants one subscription per event name; read `subscriptions`.
   */
  subscriptionId: string;
  /** One entry per event name, in the order subscribed. Always set by `McpEventSubscriber`. */
  readonly subscriptions?: readonly McpEventSubscriptionGrant[];
  unsubscribe(): Promise<void>;
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

/** Milliseconds until a grant should be renewed, or `undefined` for one that never expires. */
function refreshDelay(refreshBefore: string | undefined, now: number): number | undefined {
  if (refreshBefore === undefined) return undefined;
  const until = Date.parse(refreshBefore);
  if (Number.isNaN(until)) return undefined;
  const left = until - now;
  return Math.min(
    MAX_TIMER_MS,
    Math.max(MIN_REFRESH_DELAY_MS, left - Math.min(REFRESH_MARGIN_MS, left / 10)),
  );
}

type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** What a subscriber keeps per receiver: callbacks by URL token, and the pending renewals. */
interface Registry {
  readonly callbacks: Map<string, McpEventCallback>;
  readonly timers: Set<NodeJS.Timeout>;
}

interface ListedEvent {
  readonly name: string;
  readonly delivery?: unknown;
}

/** Every event of `events/list`, page by page. */
async function listEvents(rpc: Rpc): Promise<ListedEvent[]> {
  const listed: ListedEvent[] = [];
  let cursor: unknown;
  do {
    const result = (await rpc("events/list", cursor === undefined ? {} : { cursor })) as
      | { events?: unknown; nextCursor?: unknown }
      | undefined;
    const events = Array.isArray(result?.events) ? (result.events as unknown[]) : [];
    listed.push(
      ...events.filter(
        (event): event is ListedEvent =>
          typeof (event as { name?: unknown } | null)?.name === "string",
      ),
    );
    cursor = result?.nextCursor;
  } while (typeof cursor === "string");
  return listed;
}

/** Whether the event says it has `mode`; one that says nothing is taken to have webhook only. */
function offers({ delivery }: ListedEvent, mode: "webhook" | "push" | "poll"): boolean {
  return Array.isArray(delivery) ? delivery.includes(mode) : mode === "webhook";
}

/** Where and how each name of one `subscribe` call is subscribed. */
interface Target {
  readonly args: Record<string, unknown>;
  readonly url: string;
  readonly callback: McpEventCallback;
}

async function subscribeOne(
  rpc: Rpc,
  name: string,
  target: Target,
): Promise<McpEventSubscriptionGrant> {
  const { args, url, callback } = target;
  const result = (await rpc("events/subscribe", {
    name,
    arguments: args,
    delivery: { mode: "webhook", url, secret: callback.secret },
  })) as { id?: unknown; refreshBefore?: unknown } | undefined;
  if (typeof result?.id !== "string" || result.id === "") {
    throw new NetworkError(`MCP events/subscribe returned no subscription id for ${name}`, {
      code: "mcp_http_error",
    });
  }
  callback.ids.add(result.id);
  const refreshBefore = typeof result.refreshBefore === "string" ? result.refreshBefore : undefined;
  return { name, id: result.id, refreshBefore };
}

function schedule(registry: Registry, delay: number, run: () => void): void {
  const timer = setTimeout(() => {
    registry.timers.delete(timer);
    run();
  }, delay);
  timer.unref();
  registry.timers.add(timer);
}

interface Renewal {
  readonly registry: Registry;
  readonly renew: () => Promise<McpEventSubscriptionGrant>;
  /** False once the subscription was cancelled or the subscriber closed. */
  readonly live: () => boolean;
  readonly onError: ((error: Error) => void) | undefined;
}

/** Renews `grant` before its `refreshBefore`, retrying a failed renewal until it runs out. */
function keepAlive(grant: McpEventSubscriptionGrant, renewal: Renewal): void {
  const delay = refreshDelay(grant.refreshBefore, Date.now());
  if (delay === undefined) return;
  schedule(renewal.registry, delay, () => {
    if (!renewal.live()) return;
    renewal.renew().then(
      (renewed) => keepAlive(renewed, renewal),
      (error: unknown) => {
        renewal.onError?.(error instanceof Error ? error : new Error(String(error)));
        const until =
          grant.refreshBefore === undefined ? Number.NaN : Date.parse(grant.refreshBefore);
        if (until > Date.now() + MIN_REFRESH_DELAY_MS) {
          schedule(renewal.registry, MIN_REFRESH_DELAY_MS, () => {
            if (renewal.live()) keepAlive(grant, renewal);
          });
        }
      },
    );
  });
}

/** Subscribes to events from one MCP server through a local webhook receiver. */
export class McpEventSubscriber {
  private readonly options: McpEventSubscriberOptions;
  private readonly client: McpClient;
  private readonly registry: Registry = { callbacks: new Map(), timers: new Set() };
  private readonly headers = new EventHeaders();
  private readonly feeds = new Set<EventFeed>();
  private readonly cursors = memoryCursors();
  private httpServer: Server | undefined;
  private origin = "";
  private connected = false;

  constructor(options: McpEventSubscriberOptions) {
    this.options = options;
    this.client = createMcpClient(
      this.name,
      options.server,
      this.headers.on(boundFetch(options.fetch)),
    );
  }

  private get name(): string {
    return this.options.name ?? "mcp-events";
  }

  private readonly rpc = async (
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> => {
    const message = (await this.client.call?.(method, params)) as
      | { result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } }
      | undefined;
    if (message?.error !== undefined) throw eventRefusal(method, message.error);
    if (method === "events/list") this.headers.learn(message?.result);
    return message?.result;
  };

  private async connect(): Promise<void> {
    if (this.connected) return;
    await this.client.initialize();
    this.connected = true;
  }

  private async start(): Promise<void> {
    if (this.httpServer !== undefined) return this.connect();
    const server = createServer((req, res) => this.receive(req, res));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.options.port ?? 0, this.options.host ?? "127.0.0.1", resolve);
    });
    this.httpServer = server;
    const { port } = server.address() as AddressInfo;
    this.origin = trimTrailingSlashes(this.options.callbackOrigin ?? `http://127.0.0.1:${port}`);
    await this.connect();
  }

  private receive(req: IncomingMessage, res: ServerResponse): void {
    receiveMcpEvent(req, res, this.registry.callbacks);
  }

  async subscribe(options: McpEventSubscribeOptions): Promise<McpEventSubscription> {
    await this.start();
    const { rpc } = this;
    const listed = await listEvents(rpc);
    const names =
      options.events ??
      listed.filter((event) => offers(event, "webhook")).map((event) => event.name);
    const args = options.arguments ?? {};
    const token = randomBytes(16).toString("hex");
    const url = `${this.origin}/mcp-events/${token}`;
    const callback: McpEventCallback = {
      secret: createMcpEventSecret(),
      ids: new Set(),
      pending: names.length,
      seen: [],
      onEvent: options.onEvent,
    };
    const { callbacks } = this.registry;
    callbacks.set(token, callback);
    const target: Target = { args, url, callback };
    const live = () => callbacks.get(token) === callback;
    const grants: McpEventSubscriptionGrant[] = [];
    try {
      for (const name of names) {
        const grant = await subscribeOne(rpc, name, target);
        callback.pending--;
        grants.push(grant);
        keepAlive(grant, {
          registry: this.registry,
          renew: () => subscribeOne(rpc, name, target),
          live,
          onError: options.onError,
        });
      }
    } catch (error) {
      callbacks.delete(token);
      throw error;
    }
    return {
      subscriptionId: grants[0]?.id ?? "",
      subscriptions: grants,
      unsubscribe: async () => {
        callbacks.delete(token);
        for (const { name } of grants) {
          await rpc("events/unsubscribe", {
            name,
            arguments: args,
            delivery: { mode: "webhook", url },
          });
        }
      },
    };
  }

  /**
   * Follows one event by push or poll. Resolves once the server took the subscription, and rejects
   * when it refuses it or offers neither mode (`mcp_event_delivery_unsupported`).
   */
  async watch(options: McpEventWatchOptions): Promise<McpEventWatch> {
    await this.connect();
    const { event, arguments: args = {}, cursors = this.cursors, minPollMs = 1_000 } = options;
    const delivery = await this.deliveryOf(event, options.delivery);
    const feed = new EventFeed(
      { request: this.rpc, stream: this.stream },
      {
        ...options,
        serverName: this.name,
        name: event,
        args,
        cursors,
        cursorKey: cursorKey(this.name, event, args),
        minPollMs,
      },
    );
    this.feeds.add(feed);
    const close = async (): Promise<void> => {
      this.feeds.delete(feed);
      await feed.close();
    };
    try {
      await feed.start(delivery);
    } catch (error) {
      await close();
      throw error;
    }
    return { event, delivery, close };
  }

  private async deliveryOf(
    event: string,
    asked: "push" | "poll" | undefined,
  ): Promise<"push" | "poll"> {
    const listed = (await listEvents(this.rpc)).find(({ name }) => name === event);
    const modes = asked === undefined ? (["push", "poll"] as const) : [asked];
    const mode = modes.find((each) => listed !== undefined && offers(listed, each));
    if (mode !== undefined) return mode;
    const what =
      listed === undefined
        ? `lists no event ${event}`
        : `does not offer ${modes.join(" or ")} delivery of ${event}`;
    throw new ConfigurationError(`MCP ${this.name} ${what}`, {
      code: "mcp_event_delivery_unsupported",
    });
  }

  private readonly stream: EventFeedConnection["stream"] = async (method, ...rest) => {
    try {
      await this.client.openStream?.(method, ...rest);
    } catch (error) {
      throw error instanceof ProtocolError ? eventRefusal(method, error) : error;
    }
  };

  async close(): Promise<void> {
    await Promise.all([...this.feeds].map((feed) => feed.close()));
    this.feeds.clear();
    const { callbacks, timers } = this.registry;
    callbacks.clear();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    const server = this.httpServer;
    this.httpServer = undefined;
    this.connected = false;
    await this.client.close();
    if (server !== undefined) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  }
}

/** Create a subscriber for one MCP server. Call `close()` when done. */
export function createMcpEventSubscriber(options: McpEventSubscriberOptions): McpEventSubscriber {
  return new McpEventSubscriber(options);
}
