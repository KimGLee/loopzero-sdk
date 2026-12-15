/**
 * Opening the WebSocket of a realtime voice provider with Node's own client (Node 22+): the URL
 * from an API root, and the handshake under a deadline and the caller's signal.
 */

import { VoiceProviderFailure } from "./audio-api.js";

/** `<baseUrl><path>` as a WebSocket URL; a bad base URL is a build-time `TypeError`. */
export function voiceSocketUrl(factory: string, baseUrl: string, path: string): URL {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new TypeError(`${factory}: baseUrl must be an absolute URL`);
  }
  const schemes: Record<string, string> = {
    "http:": "ws:",
    "https:": "wss:",
    "ws:": "ws:",
    "wss:": "wss:",
  };
  const scheme = schemes[url.protocol];
  // The value is not echoed: a base URL can carry credentials in its user info or query.
  if (scheme === undefined)
    throw new TypeError(`${factory}: baseUrl must be http, https, ws or wss`);
  url.protocol = scheme;
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${path}`;
  return url;
}

/** What {@link openVoiceSocket} needs to reach one provider. */
export interface VoiceSocketTarget {
  readonly operation: VoiceProviderFailure["operation"];
  readonly url: string;
  readonly authorization: string;
  readonly connectTimeoutMs: number;
}

/**
 * Open a WebSocket and resolve once it is open. A refused or broken handshake is
 * `connect_failed`, the deadline `timeout` (`phase: "connect"`), the caller's abort `aborted`.
 */
export function openVoiceSocket(
  target: VoiceSocketTarget,
  signal: AbortSignal | undefined,
): Promise<WebSocket> {
  const failure = (
    code: VoiceProviderFailure["code"],
    detail: VoiceProviderFailure["detail"] = {},
  ) => new VoiceProviderFailure(target.operation, code, detail);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(failure("aborted"));
    const ws = new WebSocket(target.url, { headers: { authorization: target.authorization } });
    ws.binaryType = "arraybuffer";
    const settle = (outcome: VoiceProviderFailure | undefined) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      ws.onopen = null;
      ws.onerror = null;
      ws.onclose = null;
      if (outcome === undefined) return resolve(ws);
      ws.close();
      reject(outcome);
    };
    const onAbort = () => settle(failure("aborted"));
    const timer = setTimeout(
      () => settle(failure("timeout", { phase: "connect", timeout_ms: target.connectTimeoutMs })),
      target.connectTimeoutMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    ws.onopen = () => settle(undefined);
    // Node's WebSocket reports a refused upgrade without its status: the failure says so.
    ws.onerror = () => settle(failure("connect_failed", { reason: "handshake_failed" }));
    ws.onclose = () => settle(failure("connect_failed", { reason: "closed_before_open" }));
  });
}
