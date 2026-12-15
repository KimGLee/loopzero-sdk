// The Streamable HTTP server-to-client stream: a `GET` on the MCP endpoint that the server keeps
// open to push notifications and requests outside any client request (spec 2025-03-26 and later,
// "Listening for Messages from the Server"). A resource update can only reach an HTTP client this
// way, because nothing else is open when the resource changes.
//
// The server MAY not offer it, and says so with `405`; that is a typed refusal, not a retry.
// A stream that ends or fails after it opened is reopened with backoff a bounded number of times,
// then reported as lost.

import { NetworkError } from "../../errors.js";
import { diag } from "../diagnostics.js";
import { readSseData, reconnectDelay } from "./rpc-helpers.js";

/** The pump's position: the body being read (none after a failed reopen) and reopens spent. */
interface PumpState {
  body: ReadableStream<Uint8Array> | undefined;
  attempts: number;
}

/** Reopen attempts after an open stream ends, before it is reported lost. */
const MAX_REOPEN_ATTEMPTS = 2;

/** What the stream needs from the client that owns it. @internal */
export interface NotificationStreamDeps {
  readonly serverName: string;
  readonly url: string;
  readonly fetchImpl: typeof fetch;
  /** Headers of the owning client (session id, protocol version, auth). */
  readonly headers: () => Promise<Record<string, string>>;
  /** Deadline for the server to answer the `GET` with headers. */
  readonly openTimeoutMs: number;
  /** Every parsed JSON-RPC message the server sends on the stream. */
  readonly onMessage: (message: unknown) => void;
  /** Called once when the stream is lost for good. */
  readonly onLost: (error: NetworkError) => void;
}

/** One server-to-client stream; `open()` resolves when the server accepted it. @internal */
export class HttpNotificationStream {
  private controller: AbortController | undefined;
  private stopped = false;

  constructor(private readonly deps: NotificationStreamDeps) {}

  /** Opens the stream and starts reading it in the background. Rejects with a typed error. */
  async open(): Promise<void> {
    const body = await this.connect();
    void this.pump(body);
  }

  /** Stops reading; no reopen and no `onLost` after this. */
  stop(): void {
    this.stopped = true;
    this.controller?.abort();
    this.controller = undefined;
  }

  private async connect(): Promise<ReadableStream<Uint8Array>> {
    const { serverName, url, fetchImpl, openTimeoutMs } = this.deps;
    const controller = new AbortController();
    this.controller = controller;
    // Bounds only the wait for headers; the body is meant to stay open indefinitely.
    const timer = setTimeout(() => controller.abort(), openTimeoutMs);
    let response: Response;
    try {
      const headers = { ...(await this.deps.headers()), accept: "text/event-stream" };
      response = await fetchImpl(url, { method: "GET", headers, signal: controller.signal });
    } catch (cause) {
      throw new NetworkError(`MCP ${serverName} notification stream could not be opened`, {
        code: "mcp_notification_stream_failed",
        cause,
      });
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 405) {
      throw new NetworkError(
        `MCP ${serverName} does not offer a server-to-client stream (GET ${url} answered 405), so it cannot push notifications outside a request`,
        { code: "mcp_notification_stream_unsupported" },
      );
    }
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || !type.includes("text/event-stream") || response.body === null) {
      throw new NetworkError(
        `MCP ${serverName} answered the notification stream GET with ${response.status} ${type || "(no content-type)"}, expected 200 text/event-stream`,
        { code: "mcp_notification_stream_failed" },
      );
    }
    return response.body;
  }

  /** Reads the stream until it ends; returns how many messages it delivered. */
  private async read(body: ReadableStream<Uint8Array>): Promise<number> {
    let delivered = 0;
    for await (const data of readSseData(body)) {
      let message: unknown;
      try {
        message = JSON.parse(data);
      } catch {
        diag(`[loopzero-sdk] MCP ${this.deps.serverName} sent a non-JSON event; skipped\n`);
        continue;
      }
      this.deps.onMessage(message);
      delivered += 1;
    }
    return delivered;
  }

  /** `read`, with a failure returned instead of thrown so the pump can decide on a reopen. */
  private async drain(
    body: ReadableStream<Uint8Array>,
  ): Promise<{ delivered: number; error?: unknown }> {
    try {
      return { delivered: await this.read(body) };
    } catch (error) {
      return { delivered: 0, error };
    }
  }

  private async reopen(
    attempt: number,
  ): Promise<{ body?: ReadableStream<Uint8Array>; error?: unknown }> {
    await reconnectDelay(attempt);
    try {
      return { body: await this.connect() };
    } catch (error) {
      return { error };
    }
  }

  /**
   * One read-then-reopen round. Returns the state for the next round, or `undefined` once the
   * reopen budget is spent. A stream that carried messages earned a fresh budget; one that closed
   * empty did not, so a server that accepts and hangs up at once cannot spin this loop forever.
   */
  private async round(state: PumpState, errors: unknown[]): Promise<PumpState | undefined> {
    const outcome = state.body === undefined ? { delivered: 0 } : await this.drain(state.body);
    if ("error" in outcome) errors.push(outcome.error);
    const attempts = outcome.delivered > 0 ? 0 : state.attempts;
    if (this.stopped || attempts >= MAX_REOPEN_ATTEMPTS) return undefined;
    const reopened = await this.reopen(attempts);
    if ("error" in reopened) errors.push(reopened.error);
    return { body: reopened.body, attempts: attempts + 1 };
  }

  private async pump(first: ReadableStream<Uint8Array>): Promise<void> {
    const errors: unknown[] = [];
    let state: PumpState | undefined = { body: first, attempts: 0 };
    while (state !== undefined && !this.stopped) state = await this.round(state, errors);
    if (!this.stopped) this.reportLost(errors.at(-1));
  }

  private reportLost(cause: unknown): void {
    this.deps.onLost(
      new NetworkError(`MCP ${this.deps.serverName} notification stream was lost`, {
        code: "mcp_notification_stream_lost",
        ...(cause !== undefined ? { cause } : {}),
      }),
    );
  }
}

/**
 * Who hears that a server's notification stream is gone for good. Each hears it once; with nobody
 * registered, the loss goes to diagnostics. @internal
 */
export class StreamLossListeners {
  private readonly listeners = new Set<(error: NetworkError) => void>();

  add(listener: ((error: NetworkError) => void) | undefined): void {
    if (listener !== undefined) this.listeners.add(listener);
  }

  clear(): void {
    this.listeners.clear();
  }

  report(error: NetworkError): void {
    const listeners = [...this.listeners];
    this.listeners.clear();
    if (listeners.length === 0) diag(`[loopzero-sdk] ${error.message}\n`);
    for (const listener of listeners) listener(error);
  }
}

/**
 * One {@link HttpNotificationStream} shared by every watcher of a client. The stream opens on the
 * first `open()`; a failed open is not cached, so the next watcher tries again. When the stream is
 * lost every `onLost` handler registered so far hears it once (with none registered the loss goes
 * to diagnostics), and the next `open()` starts a new stream.
 *
 * @internal
 */
export class SharedNotificationStream {
  private opening: Promise<void> | undefined;
  private stream: HttpNotificationStream | undefined;
  private readonly lossListeners = new StreamLossListeners();

  /** `deps` minus `onLost`, which this class owns. */
  constructor(private readonly deps: () => Omit<NotificationStreamDeps, "onLost">) {}

  open(onLost?: (error: NetworkError) => void): Promise<void> {
    this.lossListeners.add(onLost);
    if (this.opening !== undefined) return this.opening;
    const stream = new HttpNotificationStream({
      ...this.deps(),
      onLost: (error) => this.lost(error),
    });
    this.stream = stream;
    this.opening = stream.open().catch((error: unknown) => {
      this.reset();
      throw error;
    });
    return this.opening;
  }

  stop(): void {
    this.stream?.stop();
    this.reset();
    this.lossListeners.clear();
  }

  private reset(): void {
    this.stream = undefined;
    this.opening = undefined;
  }

  private lost(error: NetworkError): void {
    this.reset();
    this.lossListeners.report(error);
  }
}
