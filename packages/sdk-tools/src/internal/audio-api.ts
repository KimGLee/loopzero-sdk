/**
 * The HTTP plumbing shared by the speech and transcription backends of `loopzero-sdk-tools/voice`.
 *
 * One POST per call, to a URL built from the consumer's `baseUrl` and a fixed path. The key lives
 * only in the header the provider reads it from. Redirects are never followed (a redirect would carry the key
 * to wherever it points), the whole exchange shares one deadline, and every body is read as a
 * stream and cut off at a ceiling, so an oversized answer is refused without being buffered.
 *
 * Nothing in a {@link VoiceProviderFailure} carries a request header or the request URL's query:
 * the upstream text a failure may quote comes from the response body, which never holds the key.
 */

import { readBodyWithinLimit } from "./bounded-body.js";
import { requirePositiveInteger } from "./fixed-origin-client.js";

/** Stable failure codes of the voice backends. */
export type VoiceFailureCode =
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "invalid_request"
  | "payment_required"
  | "not_found"
  | "upstream_error"
  | "redirect_blocked"
  | "timeout"
  | "aborted"
  | "fetch_failed"
  | "too_large"
  | "invalid_response"
  | "unsupported_audio_type"
  | "empty_audio"
  | "empty_transcript"
  /** A local backend's program (`whisper-cli`, `ffmpeg`) is not installed or not executable. */
  | "binary_not_found"
  /** A local backend's program exited with a non-zero status or was killed by a signal. */
  | "process_failed"
  /**
   * A realtime stream's WebSocket handshake failed. Node's WebSocket does not expose the HTTP
   * status of a refused upgrade, so a bad key, a missing model and a network error look alike.
   */
  | "connect_failed"
  /** A realtime stream's WebSocket closed abnormally and was not, or could no longer be, reopened. */
  | "connection_closed"
  /** A realtime stream's outgoing buffer would pass its ceiling: the provider is not reading. */
  | "send_buffer_full";

/** Extra, JSON-safe fields a failure carries next to its code. */
export type VoiceFailureDetail = Record<string, string | number | boolean | null>;

/**
 * A typed failure of one speech or transcription call, or of a realtime voice. `operation` says which side failed, `code`
 * why, and `detail` holds the HTTP status, the provider's own message (cut to 300 characters) and
 * any limit that was crossed.
 */
export class VoiceProviderFailure extends Error {
  override readonly name = "VoiceProviderFailure";
  constructor(
    readonly operation: "speech" | "transcription" | "realtime",
    readonly code: VoiceFailureCode,
    readonly detail: VoiceFailureDetail = {},
  ) {
    super(
      `${operation} failed: ${code}${Object.keys(detail).length > 0 ? ` ${JSON.stringify(detail)}` : ""}`,
    );
  }
}

/** How much of an error body is read, and how much of the provider's message a failure keeps. */
const ERROR_BODY_BYTES = 16 * 1024;
const ERROR_TEXT_CHARS = 300;

const STATUS_CODES: Readonly<Record<number, VoiceFailureCode>> = {
  400: "invalid_request",
  401: "unauthorized",
  402: "payment_required",
  403: "forbidden",
  404: "not_found",
  413: "too_large",
  415: "unsupported_audio_type",
  422: "invalid_request",
  429: "rate_limited",
};

/** The `fetch` the backends call; injected in tests so nothing reaches a provider. */
export type VoiceFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What every backend's options share: who to call, with what key, under which deadline. */
export interface VoiceEndpointOptions {
  /** API key sent as `Authorization: Bearer <key>`. Required, never read from the environment. */
  apiKey: string;
  /**
   * Root of the OpenAI-compatible API, such as `https://api.openai.com/v1` or
   * {@link OPENROUTER_BASE_URL}. Required: the backend never picks a provider on its own.
   */
  baseUrl: string;
  /** Deadline of one call, headers and body together. Omitted ⇒ 60 000 ms. */
  timeoutMs?: number;
  /** Injectable `fetch` (default `globalThis.fetch`), for offline tests. */
  fetchImpl?: VoiceFetch;
}

/** OpenRouter's API root, which serves `/audio/speech`, `/audio/transcriptions` and chat completions. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export const DEFAULT_VOICE_TIMEOUT_MS = 60_000;

/** Settings every backend resolves once, at build time. */
export interface ResolvedEndpoint {
  readonly apiKey: string;
  /** The header that carries the key. Omitted ⇒ `authorization: Bearer <key>`. */
  readonly keyHeader?: { readonly name: string; readonly value: string };
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly fetchImpl: VoiceFetch;
}

/** Validate the options a factory received; a bad value throws at build time, not on first use. */
export function resolveEndpoint(factory: string, opts: VoiceEndpointOptions): ResolvedEndpoint {
  if (typeof opts.apiKey !== "string" || opts.apiKey.trim() === "") {
    throw new TypeError(`${factory}: apiKey must be a non-empty string`);
  }
  let url: URL;
  try {
    url = new URL(opts.baseUrl);
  } catch {
    throw new TypeError(`${factory}: baseUrl must be an absolute URL, got ${String(opts.baseUrl)}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new TypeError(`${factory}: baseUrl must be http or https, got ${url.protocol}`);
  }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_VOICE_TIMEOUT_MS;
  requirePositiveInteger(factory, "timeoutMs", timeoutMs);
  return {
    apiKey: opts.apiKey.trim(),
    baseUrl: opts.baseUrl.replace(/\/+$/, ""),
    timeoutMs,
    fetchImpl: opts.fetchImpl ?? ((url, init) => globalThis.fetch(url, init)),
  };
}

export function requireNonEmpty(factory: string, name: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${factory}: ${name} must be a non-empty string`);
  }
  return value;
}

/** A request body and its content type; `FormData` sets its own boundary header. */
export type VoiceRequestBody =
  | { json: unknown }
  | { form: FormData }
  | { bytes: Uint8Array; contentType: string; headers?: Readonly<Record<string, string>> };

function encodeBody(body: VoiceRequestBody): {
  contentType?: string;
  payload: NonNullable<RequestInit["body"]>;
} {
  if ("json" in body) {
    return { contentType: "application/json", payload: JSON.stringify(body.json) };
  }
  if ("form" in body) return { payload: body.form };
  return { contentType: body.contentType, payload: body.bytes as Uint8Array<ArrayBuffer> };
}

/** What replaces a secret wherever upstream text echoes it. */
export const REDACTED = "[REDACTED]";

/**
 * `text` with every occurrence of `secret` replaced by {@link REDACTED}. Applied to the whole text
 * before any cut, so a cut can never leave a prefix of the secret behind.
 */
export function redactSecret(text: string, secret: string): string {
  return secret === "" ? text : text.split(secret).join(REDACTED);
}

/**
 * POST `body` to `<baseUrl><path>` and return the 2xx response, its body still unread. A non-2xx
 * answer, a redirect, a timeout or a transport error becomes a {@link VoiceProviderFailure}.
 */
export async function postVoiceRequest(
  operation: VoiceProviderFailure["operation"],
  endpoint: ResolvedEndpoint,
  path: string,
  body: VoiceRequestBody,
  accept: string,
  signal: AbortSignal,
): Promise<Response> {
  const key = endpoint.keyHeader ?? {
    name: "authorization",
    value: `Bearer ${endpoint.apiKey}`,
  };
  const headers: Record<string, string> = {
    [key.name]: key.value,
    accept,
    "user-agent": "loopzero-sdk-tools",
  };
  if ("bytes" in body) Object.assign(headers, body.headers);
  const encoded = encodeBody(body);
  if (encoded.contentType !== undefined) headers["content-type"] = encoded.contentType;
  let response: Response;
  try {
    response = await endpoint.fetchImpl(`${endpoint.baseUrl}${path}`, {
      method: "POST",
      redirect: "manual",
      signal,
      headers,
      body: encoded.payload,
    });
  } catch (err) {
    throw transportFailure(operation, err, signal, endpoint.timeoutMs);
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new VoiceProviderFailure(operation, "redirect_blocked", { status: response.status });
  }
  if (!response.ok) {
    throw await httpFailure(operation, response, { signal, apiKey: endpoint.apiKey });
  }
  return response;
}

/** The failure of a non-2xx answer: its status, and the provider's code and message if any. */
async function httpFailure(
  operation: VoiceProviderFailure["operation"],
  response: Response,
  context: { signal: AbortSignal; apiKey: string },
): Promise<VoiceProviderFailure> {
  const { message, code } = await readErrorMessage(operation, response, context);
  return new VoiceProviderFailure(operation, STATUS_CODES[response.status] ?? "upstream_error", {
    status: response.status,
    ...(code === undefined ? {} : { provider_code: code }),
    ...(message === "" ? {} : { provider_message: message }),
  });
}

/** Map a thrown transport error to a failure: the deadline, the caller's abort, or the network. */
export function transportFailure(
  operation: VoiceProviderFailure["operation"],
  err: unknown,
  signal: AbortSignal,
  timeoutMs: number,
): VoiceProviderFailure {
  if (err instanceof VoiceProviderFailure) return err;
  const reason: unknown = signal.reason;
  if (signal.aborted && (reason as { name?: unknown } | null)?.name === "TimeoutError") {
    return new VoiceProviderFailure(operation, "timeout", { timeout_ms: timeoutMs });
  }
  if (signal.aborted) return new VoiceProviderFailure(operation, "aborted");
  const name = (err as { name?: unknown } | null)?.name;
  return new VoiceProviderFailure(operation, "fetch_failed", {
    error_name: typeof name === "string" ? name : "unknown",
  });
}

/** One deadline for the call, joined with the caller's own signal when it passed one. */
export function callSignal(timeoutMs: number, callerSignal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return callerSignal === undefined ? timeout : AbortSignal.any([timeout, callerSignal]);
}

/**
 * The whole body as bytes, refused as `too_large` once more than `limit` bytes have arrived (or the
 * declared length says so before any byte is read).
 */
export async function readBoundedBytes(
  operation: VoiceProviderFailure["operation"],
  response: Response,
  limit: number,
): Promise<Uint8Array> {
  return readBodyWithinLimit(response, limit, (excess) =>
    "declaredBytes" in excess
      ? new VoiceProviderFailure(operation, "too_large", {
          bytes: excess.declaredBytes,
          max_bytes: limit,
        })
      : new VoiceProviderFailure(operation, "too_large", {
          bytes_at_least: excess.receivedAtLeast,
          max_bytes: limit,
        }),
  );
}

/** Parse a bounded JSON body; anything that is not JSON is `invalid_response`. */
export async function readBoundedJson(
  operation: VoiceProviderFailure["operation"],
  response: Response,
  limit: number,
): Promise<unknown> {
  const text = new TextDecoder().decode(await readBoundedBytes(operation, response, limit));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new VoiceProviderFailure(operation, "invalid_response", { reason: "body_is_not_json" });
  }
}

/** The JSON shapes of an error body the backends know. */
type ErrorBody = {
  error?: { message?: unknown } | string;
  err_code?: unknown;
  err_msg?: unknown;
  category?: unknown;
  message?: unknown;
} | null;

/** The first string among `values`, cut to the message length. */
function firstText(...values: unknown[]): string | undefined {
  const found = values.find((value): value is string => typeof value === "string" && value !== "");
  return found?.slice(0, ERROR_TEXT_CHARS);
}

/** Message and code of a parsed error body; `undefined` message when it names none. */
function errorFields(body: ErrorBody): { message?: string; code?: string } {
  const error = body?.error;
  const message = firstText(
    typeof error === "string" ? error : error?.message,
    body?.err_msg,
    body?.message,
  );
  const code = firstText(body?.err_code, body?.category);
  return { ...(message === undefined ? {} : { message }), ...(code === undefined ? {} : { code }) };
}

/**
 * The provider's own message from an error body, and its code when it carries one. OpenAI and
 * OpenRouter answer `{ error: { message } }`; Deepgram answers `{ err_code, err_msg }` or
 * `{ category, message, details }` (https://developers.deepgram.com/docs/errors, read
 * 2026-12-03); a plain-text body is kept as is. The key is redacted from the whole body before the
 * message is cut to 300 characters.
 */
async function readErrorMessage(
  operation: VoiceProviderFailure["operation"],
  response: Response,
  context: { signal: AbortSignal; apiKey: string },
): Promise<{ message: string; code?: string }> {
  let text: string;
  try {
    text = new TextDecoder().decode(await readBoundedBytes(operation, response, ERROR_BODY_BYTES));
  } catch (err) {
    // An error body over the cap, or one cut by the deadline, is dropped: the status alone still
    // classifies the failure. Any other error is a bug and is not hidden.
    if (err instanceof VoiceProviderFailure || context.signal.aborted) return { message: "" };
    throw err;
  }
  text = redactSecret(text, context.apiKey);
  let fields: { message?: string; code?: string } = {};
  try {
    fields = errorFields(JSON.parse(text) as ErrorBody);
  } catch {
    // Not JSON: the text itself is the message.
  }
  return {
    message: fields.message ?? text.trim().slice(0, ERROR_TEXT_CHARS),
    ...(fields.code === undefined ? {} : { code: fields.code }),
  };
}

/** A media type without its parameters, lower-cased: `audio/ogg; codecs=opus` ⇒ `audio/ogg`. */
export function bareMediaType(mediaType: string): string {
  return (mediaType.split(";")[0] ?? "").trim().toLowerCase();
}
