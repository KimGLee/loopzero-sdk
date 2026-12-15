/**
 * One subscription to an MCP event by poll or push (SEP-3415), from a stored cursor. The client owns
 * the position: it moves only after the handler took the event, so a restart continues where the
 * last one stopped and may repeat the event it stopped in.
 *
 * @internal
 */
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { NetworkError } from "../../errors.js";

/** One event, as the server describes it. */
export interface McpEventOccurrence {
  /** Stable id of the event at its source. The same id on this subscription is the same event. */
  readonly eventId: string;
  readonly name: string;
  /** ISO 8601 time of the event. */
  readonly timestamp: string;
  /** The payload. It comes from the server unchecked. */
  readonly data: Record<string, unknown>;
}

/** Where the positions are kept between restarts. */
export interface McpEventCursorStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, cursor: string): Promise<void>;
}

export interface EventFeedOptions {
  readonly serverName: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly cursorKey: string;
  readonly cursors: McpEventCursorStore;
  readonly maxAgeMs?: number;
  readonly minPollMs: number;
  readonly onEvent: (event: McpEventOccurrence) => void | Promise<void>;
  readonly onGap?: () => void;
  readonly onError?: (error: Error) => void;
}

/** What the feed needs from the connection. */
export interface EventFeedConnection {
  /** One request; rejects with {@link EventRequestRefused} when the server refuses it. */
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** Opens a request whose notifications go to `onMessage`; settles when the stream ends. */
  stream(
    method: string,
    params: Record<string, unknown>,
    onMessage: (method: string, params: Record<string, unknown>) => void,
    signal: AbortSignal,
  ): Promise<void>;
}

/** An error object of JSON-RPC as this SDK's error. */
export function eventRefusal(
  method: string,
  error: { code?: unknown; message?: unknown; data?: unknown },
): EventRequestRefused {
  const reason =
    typeof error.data === "object" && error.data !== null
      ? (error.data as { reason?: unknown }).reason
      : undefined;
  const code = typeof error.code === "number" ? error.code : undefined;
  const detail = [
    typeof error.message === "string" ? error.message : "error",
    code === undefined ? undefined : `code ${code}`,
    typeof reason === "string" ? `reason ${reason}` : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(", ");
  return new EventRequestRefused(`MCP ${method} failed: ${detail}`, code);
}

/** The server's refusal of an `events/*` request. */
export class EventRequestRefused extends NetworkError {
  constructor(
    message: string,
    readonly rpcCode: number | undefined,
  ) {
    super(message, { code: "mcp_http_error" });
  }
}

const CURSOR = z.string().nullish();
const OCCURRENCE = z.looseObject({
  eventId: z.string(),
  name: z.string(),
  timestamp: z.string(),
  data: z.record(z.string(), z.unknown()),
  cursor: CURSOR,
});
const POLL = z.looseObject({
  events: z.array(OCCURRENCE),
  cursor: CURSOR,
  truncated: z.boolean().optional(),
  hasMore: z.boolean().optional(),
  nextPollMs: z.number().optional(),
});
const ACTIVE = z.looseObject({
  cursor: CURSOR,
  truncated: z.boolean().optional(),
  heartbeatMs: z.number().positive().optional(),
});
const ENDED = z.looseObject({
  error: z.looseObject({ code: z.number().optional(), message: z.string().optional() }),
});

const DEFAULT_POLL_MS = 30_000;
const DEFAULT_HEARTBEAT_MS = 30_000;
/** A stream silent for this many heartbeats is dead. */
const MISSED_HEARTBEATS = 3;
const MAX_BACKOFF_MS = 60_000;
const MAX_HANDLER_ATTEMPTS = 3;
const HANDLER_RETRY_MS = 250;
/** How many event ids are remembered, to drop what a resumed position repeats. */
const REMEMBERED_EVENTS = 1_000;
/** Not a valid request, no such method, event, permission or mode: asking again changes nothing. */
const FORBIDDEN = -32_024;
const FINAL_CODES = new Set([-32_600, -32_601, -32_602, -32_023, FORBIDDEN, -32_026]);

const asError = (cause: unknown): Error =>
  cause instanceof Error ? cause : new Error(String(cause));

export class EventFeed {
  private cursor: string | null = null;
  private readonly seen = new Set<string>();
  private readonly stopped = new AbortController();
  private running: Promise<void> = Promise.resolve();

  constructor(
    private readonly connection: EventFeedConnection,
    private readonly options: EventFeedOptions,
  ) {}

  /** Starts at the stored position. Rejects when the server refuses the subscription. */
  async start(mode: "poll" | "push"): Promise<void> {
    this.cursor = (await this.options.cursors.get(this.options.cursorKey)) ?? null;
    if (mode === "poll") {
      const wait = await this.poll();
      this.running = this.loop(() => this.poll(), wait);
      return;
    }
    let confirmed = (): void => undefined;
    const active = new Promise<void>((resolve) => {
      confirmed = resolve;
    });
    const first = this.stream(confirmed);
    await Promise.race([active, first]);
    this.running = this.loop(() => this.stream(() => undefined), first);
  }

  /** Resolves once the event being handled, if any, is done. */
  async close(): Promise<void> {
    this.stopped.abort();
    await this.running;
  }

  /** Runs `step` again and again; each says how long to wait for the next one. */
  private async loop(step: () => Promise<number>, first: number | Promise<number>): Promise<void> {
    const { signal } = this.stopped;
    let failures = 0;
    let next: () => number | Promise<number> = () => first;
    while (!signal.aborted) {
      let wait: number;
      try {
        wait = await next();
        failures = 0;
      } catch (cause) {
        this.failed(cause);
        wait = backoff(failures);
        failures += 1;
      }
      next = step;
      await delay(wait, undefined, { signal }).catch(() => undefined);
    }
  }

  /** Reports a failure, and stops when it is the server's last word. */
  private failed(cause: unknown): void {
    if (this.stopped.signal.aborted) return;
    const final = cause instanceof EventRequestRefused && FINAL_CODES.has(cause.rpcCode ?? 0);
    if (final) this.stopped.abort();
    this.options.onError?.(final ? this.ended(cause) : asError(cause));
  }

  private ended(cause: Error): NetworkError {
    const { serverName, name } = this.options;
    return new NetworkError(
      `MCP ${serverName} ended the subscription to ${name}: ${cause.message}`,
      {
        code: "mcp_event_subscription_ended",
        cause,
      },
    );
  }

  private params(): Record<string, unknown> {
    const { name, args, maxAgeMs } = this.options;
    return {
      name,
      arguments: args,
      cursor: this.cursor,
      ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
    };
  }

  private async poll(): Promise<number> {
    const answer = POLL.parse(await this.connection.request("events/poll", this.params()));
    this.reportGap(answer.truncated);
    for (const event of answer.events) {
      if (this.stopped.signal.aborted) return 0;
      await this.deliver(event);
    }
    await this.moveTo(answer.cursor);
    if (answer.hasMore === true) return 0;
    return Math.max(answer.nextPollMs ?? DEFAULT_POLL_MS, this.options.minPollMs);
  }

  /** One `events/stream`, until it ends. Messages are taken one at a time, in their order. */
  private async stream(onActive: () => void): Promise<number> {
    const ended = new AbortController();
    const silence = watchdog(DEFAULT_HEARTBEAT_MS * MISSED_HEARTBEATS, () => {
      ended.abort(this.silentError());
    });
    let taken: Promise<void> = Promise.resolve();
    const take = async (method: string, params: Record<string, unknown>): Promise<void> => {
      if (ended.signal.aborted || this.stopped.signal.aborted) return;
      if (method === "notifications/events/active") {
        const active = ACTIVE.parse(params);
        silence.every((active.heartbeatMs ?? DEFAULT_HEARTBEAT_MS) * MISSED_HEARTBEATS);
        this.reportGap(active.truncated);
        await this.moveTo(active.cursor);
        onActive();
        return;
      }
      await this.takeNotification(method, params);
    };
    const onMessage = (method: string, params: Record<string, unknown>): void => {
      silence.reset();
      taken = taken.then(() => take(method, params)).catch((error) => ended.abort(error));
    };
    try {
      const signal = AbortSignal.any([ended.signal, this.stopped.signal]);
      await this.connection.stream("events/stream", this.params(), onMessage, signal);
      await taken;
      ended.signal.throwIfAborted();
      return backoff(0);
    } catch (cause) {
      await taken;
      throw ended.signal.aborted ? ended.signal.reason : cause;
    } finally {
      silence.stop();
    }
  }

  private async takeNotification(method: string, params: Record<string, unknown>): Promise<void> {
    if (method === "notifications/events/event") {
      const event = OCCURRENCE.parse(params);
      await this.deliver(event);
      await this.moveTo(event.cursor);
    } else if (method === "notifications/events/heartbeat") {
      await this.moveTo(CURSOR.parse(params.cursor));
    } else if (method === "notifications/events/error") {
      this.options.onError?.(eventRefusal("events/stream", ENDED.parse(params).error));
    } else if (method === "notifications/events/terminated") {
      const { message } = eventRefusal("events/stream", ENDED.parse(params).error);
      throw new EventRequestRefused(message, FORBIDDEN);
    }
  }

  private silentError(): NetworkError {
    const { serverName, name } = this.options;
    return new NetworkError(`MCP ${serverName} went silent on the stream of ${name}`, {
      code: "mcp_event_stream_silent",
    });
  }

  private reportGap(truncated: boolean | undefined): void {
    if (truncated === true) this.options.onGap?.();
  }

  private async deliver({ eventId, name, timestamp, data }: McpEventOccurrence): Promise<void> {
    if (this.seen.has(eventId)) return;
    await this.handle({ eventId, name, timestamp, data });
    this.seen.add(eventId);
    if (this.seen.size <= REMEMBERED_EVENTS) return;
    const [oldest] = this.seen;
    this.seen.delete(oldest as string);
  }

  /** Hands the event to the app. One it cannot take after a few tries is reported and passed over. */
  private async handle(event: McpEventOccurrence): Promise<void> {
    let cause: unknown;
    for (let attempt = 1; attempt <= MAX_HANDLER_ATTEMPTS; attempt += 1) {
      try {
        await this.options.onEvent(event);
        return;
      } catch (error) {
        cause = error;
      }
      const wait = attempt === MAX_HANDLER_ATTEMPTS ? 0 : HANDLER_RETRY_MS * attempt;
      // Rejects when the watch is closed, so an event nobody took is not passed over then.
      await delay(wait, undefined, { signal: this.stopped.signal });
    }
    const why = asError(cause).message;
    this.options.onError?.(
      new NetworkError(`MCP event ${event.eventId} of ${event.name} was not handled: ${why}`, {
        code: "mcp_event_not_handled",
        cause,
      }),
    );
  }

  /** `null` means the event has no history to resume from, so there is nothing to keep. */
  private async moveTo(cursor: string | null | undefined): Promise<void> {
    if (cursor === this.cursor) return;
    this.cursor = cursor ?? null;
    if (typeof cursor === "string") await this.options.cursors.set(this.options.cursorKey, cursor);
  }
}

/** Doubles up to a minute, with jitter so a restarted server is not met by every client at once. */
function backoff(failures: number): number {
  const ceiling = Math.min(1_000 * 2 ** failures, MAX_BACKOFF_MS);
  return ceiling / 2 + Math.random() * (ceiling / 2);
}

function watchdog(firstMs: number, onSilence: () => void) {
  let ms = firstMs;
  let timer = setTimeout(onSilence, ms);
  const reset = (): void => {
    clearTimeout(timer);
    timer = setTimeout(onSilence, ms);
  };
  return {
    reset,
    every(next: number): void {
      ms = next;
      reset();
    },
    stop: (): void => clearTimeout(timer),
  };
}
