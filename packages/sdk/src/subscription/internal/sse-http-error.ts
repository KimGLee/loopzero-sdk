import { SubscriptionError } from "../types.js";

/**
 * Statuses a later attempt can get past: a timeout, a too-early, a rate limit, or a server fault.
 * Any other refusal (400, 401, 403, 404, ...) answers the request itself and stays the same however
 * many times it is sent.
 */
function isTransientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * The server answered the SSE subscribe with an HTTP error. Carries the status so the reconnect loop
 * can stop at once on a refusal no retry can change.
 *
 * @internal
 */
export class SseHttpError extends SubscriptionError {
  readonly status: number;

  constructor(status: number, statusText: string) {
    super(`SSE subscribe failed: HTTP ${status} ${statusText}`, { code: "sse_http_error" });
    this.status = status;
  }
}

/** True for an HTTP refusal that reconnecting cannot fix; the loop rethrows it at once. */
export function isFinalHttpRefusal(cause: unknown): cause is SseHttpError {
  return cause instanceof SseHttpError && !isTransientStatus(cause.status);
}
