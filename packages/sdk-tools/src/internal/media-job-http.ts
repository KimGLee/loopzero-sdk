/**
 * The HTTP plumbing shared by the video and music backends of `loopzero-sdk-tools/media-generation`.
 *
 * A generation is one long operation made of several requests (submit, poll, download). The whole
 * operation runs under one deadline joined with the caller's signal, and each request also has its
 * own, shorter one. The key lives only in the provider's key header (`authorization`, or one of
 * its own such as `xi-api-key`) and is only ever sent to the origin of the consumer's `baseUrl`: redirects are not followed, and a result hosted elsewhere is
 * fetched without any header. Every body is read as a stream and cut off at a ceiling.
 */

import { readBodyWithinLimit } from "./bounded-body.js";
import { requirePositiveInteger, requireUsableToken } from "./fixed-origin-client.js";

/** Stable failure codes of the media generation backends. */
export type MediaGenerationFailureCode =
  | "unauthorized"
  | "forbidden"
  | "payment_required"
  | "rate_limited"
  | "invalid_request"
  | "not_found"
  | "upstream_error"
  | "redirect_blocked"
  | "timeout"
  | "aborted"
  | "fetch_failed"
  | "too_large"
  | "invalid_response"
  | "job_failed"
  | "unsupported_media_type"
  | "empty_media";

/** Extra, JSON-safe fields a failure carries next to its code. */
export type MediaGenerationFailureDetail = Record<string, string | number | boolean | null>;

/** Which generator failed. */
export type MediaGenerationOperation = "video" | "music";

/**
 * A typed failure of one video or music generation. `operation` says which kind failed, `code`
 * why, and `detail` holds the HTTP status, the provider's own message (cut to 300 characters), the
 * job id once one exists and any limit that was crossed.
 */
export class MediaGenerationFailure extends Error {
  override readonly name = "MediaGenerationFailure";
  constructor(
    readonly operation: MediaGenerationOperation,
    readonly code: MediaGenerationFailureCode,
    readonly detail: MediaGenerationFailureDetail = {},
  ) {
    super(
      `${operation} generation failed: ${code}${Object.keys(detail).length > 0 ? ` ${JSON.stringify(detail)}` : ""}`,
    );
  }
}

const ERROR_BODY_BYTES = 16 * 1024;
const ERROR_TEXT_CHARS = 300;
/** Ceiling on a JSON control body (submit, status, result). Media never travels in one. */
export const CONTROL_BODY_BYTES = 1024 * 1024;
/** Hops a provider-hosted download may redirect through before it is refused. */
const MAX_DOWNLOAD_REDIRECTS = 3;

const STATUS_CODES: Readonly<Record<number, MediaGenerationFailureCode>> = {
  400: "invalid_request",
  401: "unauthorized",
  402: "payment_required",
  403: "forbidden",
  404: "not_found",
  413: "too_large",
  422: "invalid_request",
  429: "rate_limited",
};

/** The `fetch` the backends call; injected in tests so nothing reaches a provider. */
export type MediaFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What every backend's options share: who to call, with what key, under which deadlines. */
export interface MediaEndpointOptions {
  /** API key. Required, never read from the environment. */
  apiKey: string;
  /** Deadline of the whole generation: submit, every poll and the download. */
  timeoutMs?: number;
  /** Deadline of one HTTP request inside the generation. Omitted ⇒ 60 000 ms. */
  requestTimeoutMs?: number;
  /** Wait between two status reads of a queued job. Omitted ⇒ 5 000 ms. */
  pollIntervalMs?: number;
  /** Injectable `fetch` (default `globalThis.fetch`), for offline tests. */
  fetchImpl?: MediaFetch;
}

/** Options of one generation call. */
export interface MediaCallOptions {
  /** Cancels the generation. A queued provider job is cancelled too where the provider allows it. */
  signal?: AbortSignal;
}

/** Settings every backend resolves once, at build time. */
export interface ResolvedMediaEndpoint {
  readonly operation: MediaGenerationOperation;
  /** The header that carries the key, and its value. */
  readonly keyHeader: { readonly name: string; readonly value: string };
  readonly baseUrl: string;
  readonly origin: string;
  readonly timeoutMs: number;
  readonly requestTimeoutMs: number;
  readonly pollIntervalMs: number;
  readonly fetchImpl: MediaFetch;
}

/** Validate the options a factory received; a bad value throws at build time, not on first use. */
export function resolveMediaEndpoint(
  factory: string,
  operation: MediaGenerationOperation,
  opts: MediaEndpointOptions & {
    baseUrl: string;
    /** `authorization: <scheme> <key>`, or the bare key in a header of the provider's own. */
    authScheme: "Bearer" | "Key" | { header: string };
  },
  defaultTimeoutMs: number,
): ResolvedMediaEndpoint {
  const apiKey = requireUsableToken(factory, String(opts.apiKey ?? "")).trim();
  const origin = httpOrigin(factory, opts.baseUrl);
  return {
    operation,
    keyHeader:
      typeof opts.authScheme === "string"
        ? { name: "authorization", value: `${opts.authScheme} ${apiKey}` }
        : { name: opts.authScheme.header, value: apiKey },
    baseUrl: opts.baseUrl.replace(/\/+$/, ""),
    origin,
    timeoutMs: requirePositiveInteger(factory, "timeoutMs", opts.timeoutMs ?? defaultTimeoutMs),
    requestTimeoutMs: requirePositiveInteger(
      factory,
      "requestTimeoutMs",
      opts.requestTimeoutMs ?? 60_000,
    ),
    pollIntervalMs: requirePositiveInteger(factory, "pollIntervalMs", opts.pollIntervalMs ?? 5_000),
    fetchImpl: opts.fetchImpl ?? ((target, init) => globalThis.fetch(target, init)),
  };
}

/** The origin of an http(s) base URL; anything else throws at build time. */
function httpOrigin(factory: string, baseUrl: string): string {
  const url = URL.canParse(baseUrl) ? new URL(baseUrl) : undefined;
  if (url?.protocol === "https:" || url?.protocol === "http:") return url.origin;
  throw new TypeError(
    `${factory}: baseUrl must be an absolute http(s) URL, got ${String(baseUrl)}`,
  );
}

/** A provider model id: one non-empty token, such as `google/veo-3.1-fast`; whitespace is refused. */
export function requireModelId(factory: string, model: unknown): string {
  if (typeof model === "string" && /^\S+$/.test(model)) return model;
  throw new TypeError(
    `${factory}: model must be a model id without whitespace, got ${String(model)}`,
  );
}

/** The operation's signal: its deadline joined with the caller's own signal when it passed one. */
export function operationSignal(timeoutMs: number, callerSignal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(timeoutMs);
  return callerSignal === undefined ? deadline : AbortSignal.any([deadline, callerSignal]);
}

const isTimeout = (reason: unknown): boolean =>
  (reason as { name?: unknown } | null)?.name === "TimeoutError";

/**
 * Map a thrown error to a failure: a failure passes through; otherwise the operation's deadline,
 * the caller's abort, one request's own deadline, or the network.
 */
export function asMediaFailure(
  endpoint: ResolvedMediaEndpoint,
  err: unknown,
  signal: AbortSignal,
  detail: MediaGenerationFailureDetail = {},
): MediaGenerationFailure {
  if (err instanceof MediaGenerationFailure) return err;
  const { operation } = endpoint;
  if (signal.aborted && isTimeout(signal.reason)) {
    return new MediaGenerationFailure(operation, "timeout", {
      timeout_ms: endpoint.timeoutMs,
      ...detail,
    });
  }
  if (signal.aborted) return new MediaGenerationFailure(operation, "aborted", detail);
  if (isTimeout(err)) {
    return new MediaGenerationFailure(operation, "timeout", {
      request_timeout_ms: endpoint.requestTimeoutMs,
      ...detail,
    });
  }
  const name = (err as { name?: unknown } | null)?.name;
  return new MediaGenerationFailure(operation, "fetch_failed", {
    error_name: typeof name === "string" ? name : "unknown",
    ...detail,
  });
}

/** A request to the provider's own origin, which carries the key. */
export interface ProviderRequest {
  method: "GET" | "POST" | "PUT";
  url: string;
  json?: unknown;
  accept: string;
  /** The response streams for the whole operation, so only the operation's deadline applies. */
  spansOperation?: boolean;
}

/**
 * Send one request to the provider's origin and return the 2xx response, its body unread. A URL on
 * any other origin is refused before the key leaves; a redirect, a non-2xx answer, a timeout or a
 * transport error becomes a {@link MediaGenerationFailure}.
 */
export async function providerRequest(
  endpoint: ResolvedMediaEndpoint,
  request: ProviderRequest,
  signal: AbortSignal,
): Promise<Response> {
  const { operation } = endpoint;
  if (new URL(request.url).origin !== endpoint.origin) {
    throw new MediaGenerationFailure(operation, "invalid_response", {
      reason: "url_outside_provider_origin",
    });
  }
  const headers: Record<string, string> = {
    [endpoint.keyHeader.name]: endpoint.keyHeader.value,
    accept: request.accept,
    "user-agent": "loopzero-sdk-tools",
  };
  if (request.json !== undefined) headers["content-type"] = "application/json";
  const response = await endpoint.fetchImpl(request.url, {
    method: request.method,
    redirect: "manual",
    signal:
      request.spansOperation === true
        ? signal
        : AbortSignal.any([signal, AbortSignal.timeout(endpoint.requestTimeoutMs)]),
    headers,
    ...(request.json === undefined ? {} : { body: JSON.stringify(request.json) }),
  });
  await refuseUnsuccessful(operation, response);
  return response;
}

/** Throw the failure a redirect or a non-2xx response stands for. */
async function refuseUnsuccessful(
  operation: MediaGenerationOperation,
  response: Response,
): Promise<void> {
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new MediaGenerationFailure(operation, "redirect_blocked", { status: response.status });
  }
  if (response.ok) return;
  const message = await readErrorMessage(response);
  throw new MediaGenerationFailure(operation, STATUS_CODES[response.status] ?? "upstream_error", {
    status: response.status,
    ...(message === "" ? {} : { provider_message: message }),
  });
}

/**
 * The provider's own message from an error body: OpenRouter answers `{ error: { message } }`, fal
 * answers `{ detail }`; a plain-text body is kept as is. Cut to 300 characters. A body over the
 * cap is dropped, since the status alone still classifies the failure.
 */
async function readErrorMessage(response: Response): Promise<string> {
  let text: string;
  try {
    const bytes = await readBodyWithinLimit(response, ERROR_BODY_BYTES, () => new RangeError());
    text = new TextDecoder().decode(bytes);
  } catch (err) {
    if (err instanceof RangeError) return "";
    throw err;
  }
  return providerMessage(text);
}

/** The message inside a provider's error text, cut to 300 characters. */
export function providerMessage(text: string): string {
  try {
    const body = JSON.parse(text) as {
      error?: { message?: unknown } | string;
      detail?: unknown;
    } | null;
    const error = body?.error;
    if (typeof error === "string") return error.slice(0, ERROR_TEXT_CHARS);
    if (typeof error?.message === "string") return error.message.slice(0, ERROR_TEXT_CHARS);
    if (typeof body?.detail === "string") return body.detail.slice(0, ERROR_TEXT_CHARS);
  } catch {
    // Not JSON: the text itself is the message.
  }
  return text.trim().slice(0, ERROR_TEXT_CHARS);
}

/** The whole body as bytes, refused as `too_large` past `limit`. */
export function readBoundedBytes(
  operation: MediaGenerationOperation,
  response: Response,
  limit: number,
): Promise<Uint8Array> {
  return readBodyWithinLimit(response, limit, (excess) =>
    "declaredBytes" in excess
      ? new MediaGenerationFailure(operation, "too_large", {
          bytes: excess.declaredBytes,
          max_bytes: limit,
        })
      : new MediaGenerationFailure(operation, "too_large", {
          bytes_at_least: excess.receivedAtLeast,
          max_bytes: limit,
        }),
  );
}

/** A bounded JSON object body; anything else is `invalid_response`. */
export async function readJsonObject(
  operation: MediaGenerationOperation,
  response: Response,
): Promise<Record<string, unknown>> {
  const text = new TextDecoder().decode(
    await readBoundedBytes(operation, response, CONTROL_BODY_BYTES),
  );
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new MediaGenerationFailure(operation, "invalid_response", { reason: "body_is_not_json" });
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new MediaGenerationFailure(operation, "invalid_response", {
      reason: "body_is_not_an_object",
    });
  }
  return value as Record<string, unknown>;
}

/** A media type without its parameters, lower-cased: `video/mp4; codecs=avc1` ⇒ `video/mp4`. */
export function bareMediaType(mediaType: string | null): string {
  return ((mediaType ?? "").split(";")[0] ?? "").trim().toLowerCase();
}

/** Encoded media and the type it was labelled with. */
export interface MediaBytes {
  bytes: Uint8Array;
  mimeType: string;
}

/**
 * Read a media body: its `Content-Type` must be under `family` (`video/` or `audio/`), or
 * `application/octet-stream` when `sniff` recognises the bytes. Empty is `empty_media`.
 */
export async function readMediaBody(
  operation: MediaGenerationOperation,
  response: Response,
  limit: number,
  family: "video/" | "audio/",
  sniff: (bytes: Uint8Array) => string | undefined,
): Promise<MediaBytes> {
  const declared = bareMediaType(response.headers.get("content-type"));
  if (declared !== "" && !declared.startsWith(family) && declared !== "application/octet-stream") {
    await response.body?.cancel();
    throw new MediaGenerationFailure(operation, "unsupported_media_type", {
      content_type: declared,
    });
  }
  const bytes = await readBoundedBytes(operation, response, limit);
  if (bytes.length === 0) throw new MediaGenerationFailure(operation, "empty_media");
  const mimeType = declared.startsWith(family) ? declared : sniff(bytes);
  if (mimeType === undefined) {
    throw new MediaGenerationFailure(operation, "unsupported_media_type", {
      content_type: declared === "" ? "none" : declared,
    });
  }
  return { bytes, mimeType };
}

/** True for a dotted IPv4 literal in a loopback, private, link-local, CGNAT or "this" range. */
function isPrivateIpv4(host: string): boolean {
  const octets = host.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part))) return false;
  const [a = 0, b = 0] = octets;
  const privateRanges: ReadonlyArray<[number, number, number]> = [
    [0, 0, 255],
    [10, 0, 255],
    [127, 0, 255],
    [169, 254, 254],
    [172, 16, 31],
    [192, 168, 168],
    [100, 64, 127],
  ];
  return privateRanges.some(([first, low, high]) => a === first && b >= low && b <= high);
}

/** True for a host a provider-hosted download may never point at: loopback, link-local, private. */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.includes(":")) return host === "::1" || host === "::" || /^(fc|fd|fe[89ab])/.test(host);
  return isPrivateIpv4(host);
}

/**
 * GET a result the provider hosts on another origin (a CDN), with no authorization header. Only
 * https is fetched, a literal private or loopback host is refused, and at most three redirects are
 * followed, each checked the same way.
 */
export async function fetchHostedResult(
  endpoint: ResolvedMediaEndpoint,
  url: string,
  signal: AbortSignal,
): Promise<Response> {
  const { operation } = endpoint;
  let target = url;
  for (let hop = 0; hop <= MAX_DOWNLOAD_REDIRECTS; hop++) {
    const parsed = new URL(target);
    if (parsed.protocol !== "https:" || isPrivateHost(parsed.hostname)) {
      throw new MediaGenerationFailure(operation, "invalid_response", {
        reason: "result_url_not_public_https",
      });
    }
    const response = await endpoint.fetchImpl(parsed.href, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(endpoint.requestTimeoutMs)]),
      headers: { "user-agent": "loopzero-sdk-tools" },
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      await response.body?.cancel();
      target = new URL(location, parsed).href;
      continue;
    }
    await refuseUnsuccessful(operation, response);
    return response;
  }
  throw new MediaGenerationFailure(operation, "redirect_blocked", {
    max_redirects: MAX_DOWNLOAD_REDIRECTS,
  });
}

/** Wait `ms`, or reject as soon as `signal` aborts. */
function waitForNextPoll(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** What a status read says: still running, or finished with a value. A failed job throws instead. */
export type JobState<T> = { finished: false } | { finished: true; value: T };

/**
 * Read `statusUrl` every `pollIntervalMs` until `classify` says the job finished, and return its
 * value. The wait before each read and the read itself both stop when `signal` aborts.
 */
export async function pollJob<T>(
  endpoint: ResolvedMediaEndpoint,
  statusUrl: string,
  signal: AbortSignal,
  classify: (status: Record<string, unknown>) => JobState<T>,
): Promise<T> {
  for (;;) {
    await waitForNextPoll(endpoint.pollIntervalMs, signal);
    const response = await providerRequest(
      endpoint,
      { method: "GET", url: statusUrl, accept: "application/json" },
      signal,
    );
    const state = classify(await readJsonObject(endpoint.operation, response));
    if (state.finished) return state.value;
  }
}

/** `ftyp` at offset 4 marks an ISO base media file (MP4, MOV). */
export function sniffVideo(bytes: Uint8Array): string | undefined {
  const tag = String.fromCharCode(...bytes.subarray(4, 8));
  if (tag === "ftyp") return "video/mp4";
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "video/webm";
  }
  return undefined;
}

/** `ID3` or an MPEG frame sync is MP3; `RIFF....WAVE` is WAV. */
export function sniffAudio(bytes: Uint8Array): string | undefined {
  const head = String.fromCharCode(...bytes.subarray(0, 4));
  if (head === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WAVE") {
    return "audio/wav";
  }
  if (head.startsWith("ID3")) return "audio/mpeg";
  if (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) return "audio/mpeg";
  return undefined;
}
