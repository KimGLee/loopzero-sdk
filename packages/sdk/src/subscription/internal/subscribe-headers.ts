import type { SubscribeOptions } from "../loopzero-subscribe.js";
import { SubscriptionError, type SubscriptionTransport } from "../types.js";

/** True when the caller passed at least one request header. */
export function hasHeaders(opts: SubscribeOptions): boolean {
  return opts.headers !== undefined && Object.keys(opts.headers).length > 0;
}

/**
 * Refuse request headers on an explicit `ws` transport. The WebSocket constructor takes a URL and
 * protocols only, so the headers would be dropped and the server would see an unauthenticated
 * request. Thrown before any connection, and never retried.
 *
 * @internal
 */
export function rejectHeadersOverWs(
  transport: SubscriptionTransport,
  opts: SubscribeOptions,
): void {
  if (transport !== "ws" || !hasHeaders(opts)) return;
  throw new SubscriptionError(
    `LoopZero.subscribe(transport='ws'): opts.headers (${Object.keys(opts.headers ?? {}).join(", ")}) cannot be sent over WebSocket, which takes no request headers. Use transport 'sse' or 'auto', or carry the credential in the subscription input.`,
    { code: "ws_headers_unsupported" },
  );
}
