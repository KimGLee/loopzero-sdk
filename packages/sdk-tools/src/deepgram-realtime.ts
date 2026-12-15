/**
 * Deepgram realtime speech-to-text (OC-103) over its WebSocket, `wss://api.deepgram.com/v1/listen`
 * (https://developers.deepgram.com/reference/speech-to-text/listen-streaming, read 2026-12-03),
 * with Node's own `WebSocket` (Node 22+): no dependency.
 *
 * The protocol, as Deepgram documents it under https://developers.deepgram.com/docs/:
 * - audio goes up as binary frames; an empty frame closes the stream by accident, so an empty
 *   chunk is never sent (stt-troubleshooting-websocket-data-and-net-errors);
 * - `{"type":"KeepAlive"}` as a TEXT frame every 3 to 5 seconds keeps a quiet stream from the
 *   no-audio timeout (audio-keep-alive). It is sent only for an interval that carried nothing else;
 * - `{"type":"Finalize"}` flushes the buffered audio; the answer is a `Results` with
 *   `from_finalize: true`, when there was audio to flush (finalize);
 * - `{"type":"CloseStream"}` makes Deepgram send its last results and a `Metadata` message, then
 *   close (close-stream);
 * - `Results` carry `is_final` and `speech_final`; `UtteranceEnd` (with `utterance_end_ms`, which
 *   needs `interim_results`) and `SpeechStarted` (with `vad_events`) are their own messages;
 * - an `Error` message such as a `SchemaError` leaves the stream open; a fatal failure is a close
 *   frame (`1008 DATA-0000` for audio Deepgram cannot decode, `1011 NET-0000`/`NET-0001`/
 *   `NET-0002` for timeouts).
 *
 * Recovery follows OpenClaw's session (`src/realtime-transcription/websocket-session.ts`): a
 * connection that drops after it opened is reopened up to `maxReconnectAttempts` times with an
 * exponential delay, the budget resets after 30 s of stable connection, audio sent meanwhile is
 * queued under a byte ceiling that drops the oldest first, and a send buffer that passes its
 * ceiling ends the session instead of growing. Unlike OpenClaw, a `1008` close (bad audio) is not
 * retried, since the same audio would fail again, and dropped audio is reported.
 */

import { redactSecret, requireNonEmpty, VoiceProviderFailure } from "./internal/audio-api.js";
import {
  applyExtraQuery,
  DEEPGRAM_BASE_URL,
  type DeepgramOptions,
  deepgramQuery,
  resolveDeepgramKey,
} from "./internal/deepgram.js";
import { EventChannel } from "./internal/event-channel.js";
import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import { openVoiceSocket, voiceSocketUrl } from "./internal/voice-socket.js";
import type {
  RealtimeSessionCallOptions,
  RealtimeTranscriber,
  RealtimeTranscriptionEvent,
  RealtimeTranscriptionSession,
  RealtimeWord,
} from "./realtime-transcription.js";

/** Raw audio encodings Deepgram's streaming endpoint accepts; omit for containerized audio. */
export type DeepgramStreamEncoding =
  | "linear16"
  | "linear32"
  | "flac"
  | "alaw"
  | "mulaw"
  | "amr-nb"
  | "amr-wb"
  | "opus"
  | "ogg-opus"
  | "speex"
  | "g729";

/** Options for {@link createDeepgramRealtimeTranscriber}. */
export interface DeepgramRealtimeTranscriberOptions extends DeepgramOptions {
  /** Encoding of raw audio. Omitted ⇒ Deepgram reads the container (Ogg, WebM, WAV). */
  encoding?: DeepgramStreamEncoding;
  /** Sample rate in Hz; required with `encoding`. */
  sampleRate?: number;
  /** Channels of raw audio; sent with `encoding`. Omitted ⇒ 1. */
  channels?: number;
  /** Send interim results. Omitted ⇒ `true`. */
  interimResults?: boolean;
  /**
   * `utterance_end_ms`: the gap after the last final word that yields `utterance_end`. Omitted ⇒
   * 1000 (Deepgram's minimum) when interim results are on; `false` ⇒ not sent.
   */
  utteranceEndMs?: number | false;
  /** `vad_events`, which yields `speech_started`. Omitted ⇒ `true`. */
  vadEvents?: boolean;
  /** `endpointing` in ms, or `false` to turn it off. Omitted ⇒ Deepgram's default (10 ms). */
  endpointingMs?: number | false;
  /** Deadline of the WebSocket handshake. Omitted ⇒ 10 000 ms. */
  connectTimeoutMs?: number;
  /** How long `close()` waits for Deepgram's last results and close. Omitted ⇒ 5 000 ms. */
  closeTimeoutMs?: number;
  /** Interval of the `KeepAlive` check. Omitted ⇒ 4 000 ms (Deepgram asks for 3 to 5 s). */
  keepAliveIntervalMs?: number;
  /** Reopen attempts after a dropped connection; 0 never reopens. Omitted ⇒ 5. */
  maxReconnectAttempts?: number;
  /** Delay before the first reopen, doubled for each next one up to 30 s. Omitted ⇒ 1 000 ms. */
  reconnectDelayMs?: number;
  /** Audio held while reconnecting; past it the oldest is dropped. Omitted ⇒ 2 MiB. */
  maxQueuedAudioBytes?: number;
  /** Ceiling of the socket's unsent bytes; past it the session fails. Omitted ⇒ 1 MiB. */
  maxBufferedBytes?: number;
}

interface StreamConfig {
  readonly url: string;
  readonly apiKey: string;
  readonly connectTimeoutMs: number;
  readonly closeTimeoutMs: number;
  readonly keepAliveIntervalMs: number;
  readonly maxReconnectAttempts: number;
  readonly reconnectDelayMs: number;
  readonly maxQueuedAudioBytes: number;
  readonly maxBufferedBytes: number;
}

const FACTORY = "createDeepgramRealtimeTranscriber";
/** A connection open this long earns back the whole reconnect budget (OpenClaw's figure). */
const STABLE_CONNECTION_MS = 30_000;
const MAX_RECONNECT_DELAY_MS = 30_000;
/** Settled text one turn may hold (OpenClaw's figure), and events a slow reader may leave unread. */
const MAX_TURN_BYTES = 256 * 1024;
const MAX_UNREAD_EVENTS = 10_000;

function failure(code: VoiceProviderFailure["code"], detail: VoiceProviderFailure["detail"] = {}) {
  return new VoiceProviderFailure("transcription", code, detail);
}

function setAudioFormat(params: URLSearchParams, opts: DeepgramRealtimeTranscriberOptions): void {
  if (opts.encoding === undefined) return;
  if (opts.sampleRate === undefined) {
    throw new TypeError(`${FACTORY}: sampleRate is required when encoding is set`);
  }
  params.set("encoding", requireNonEmpty(FACTORY, "encoding", opts.encoding));
  params.set("sample_rate", String(requirePositiveInteger(FACTORY, "sampleRate", opts.sampleRate)));
  params.set("channels", String(requirePositiveInteger(FACTORY, "channels", opts.channels ?? 1)));
}

function setStreamFeatures(params: URLSearchParams, opts: DeepgramRealtimeTranscriberOptions) {
  const interim = opts.interimResults ?? true;
  params.set("interim_results", String(interim));
  const utteranceEnd = opts.utteranceEndMs ?? (interim ? 1000 : false);
  if (utteranceEnd !== false) {
    params.set(
      "utterance_end_ms",
      String(requirePositiveInteger(FACTORY, "utteranceEndMs", utteranceEnd)),
    );
  }
  params.set("vad_events", String(opts.vadEvents ?? true));
  if (opts.endpointingMs !== undefined) {
    params.set(
      "endpointing",
      opts.endpointingMs === false
        ? "false"
        : String(requirePositiveInteger(FACTORY, "endpointingMs", opts.endpointingMs)),
    );
  }
}

function positive(name: string, value: number | undefined, fallback: number): number {
  return requirePositiveInteger(FACTORY, name, value ?? fallback);
}

function resolveStream(opts: DeepgramRealtimeTranscriberOptions): StreamConfig {
  const apiKey = resolveDeepgramKey(FACTORY, opts);
  const url = voiceSocketUrl(FACTORY, opts.baseUrl ?? DEEPGRAM_BASE_URL, "/listen");
  const params = deepgramQuery(FACTORY, opts);
  setAudioFormat(params, opts);
  setStreamFeatures(params, opts);
  applyExtraQuery(params, opts);
  url.search = params.toString();
  const attempts = opts.maxReconnectAttempts ?? 5;
  if (!Number.isInteger(attempts) || attempts < 0) {
    throw new TypeError(`${FACTORY}: maxReconnectAttempts must be a non-negative integer`);
  }
  return {
    url: url.toString(),
    apiKey,
    connectTimeoutMs: positive("connectTimeoutMs", opts.connectTimeoutMs, 10_000),
    closeTimeoutMs: positive("closeTimeoutMs", opts.closeTimeoutMs, 5_000),
    keepAliveIntervalMs: positive("keepAliveIntervalMs", opts.keepAliveIntervalMs, 4_000),
    maxReconnectAttempts: attempts,
    reconnectDelayMs: positive("reconnectDelayMs", opts.reconnectDelayMs, 1_000),
    maxQueuedAudioBytes: positive("maxQueuedAudioBytes", opts.maxQueuedAudioBytes, 2 * 1024 * 1024),
    maxBufferedBytes: positive("maxBufferedBytes", opts.maxBufferedBytes, 1024 * 1024),
  };
}

function openSocket(config: StreamConfig, signal: AbortSignal | undefined): Promise<WebSocket> {
  return openVoiceSocket(
    {
      operation: "transcription",
      url: config.url,
      authorization: `Token ${config.apiKey}`,
      connectTimeoutMs: config.connectTimeoutMs,
    },
    signal,
  );
}

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null ? (value as JsonRecord) : {};
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" ? value : fallback;
}

function wordOf(raw: unknown): RealtimeWord {
  const word = record(raw);
  return {
    word: String(word.word ?? ""),
    ...(typeof word.punctuated_word === "string" ? { punctuatedWord: word.punctuated_word } : {}),
    startSeconds: numberOr(word.start, 0),
    endSeconds: numberOr(word.end, 0),
    confidence: numberOr(word.confidence, 0),
    ...(typeof word.speaker === "number" ? { speaker: word.speaker } : {}),
  };
}

/** A `Results` message as a transcript event, or `undefined` for one with no text and no signal. */
function transcriptOf(message: JsonRecord): RealtimeTranscriptionEvent | undefined {
  const alternatives = record(message.channel).alternatives;
  const best = record(Array.isArray(alternatives) ? alternatives[0] : undefined);
  if (best.transcript !== undefined && typeof best.transcript !== "string") {
    throw failure("invalid_response", { reason: "transcript_not_a_string" });
  }
  const text = typeof best.transcript === "string" ? best.transcript.trim() : "";
  const speechFinal = message.speech_final === true;
  const fromFinalize = message.from_finalize === true;
  if (text === "" && !speechFinal && !fromFinalize) return undefined;
  return {
    type: "transcript",
    text,
    isFinal: message.is_final === true,
    speechFinal,
    fromFinalize,
    startSeconds: numberOr(message.start, 0),
    durationSeconds: numberOr(message.duration, 0),
    ...(typeof best.confidence === "number" ? { confidence: best.confidence } : {}),
    words: Array.isArray(best.words) ? best.words.map(wordOf) : [],
  };
}

/** Close codes not worth a reconnect: bad audio (1008) and the application range (4000-4999). */
function isPermanentClose(code: number, reason: string): boolean {
  return code === 1008 || (code >= 4000 && code < 5000) || reason.startsWith("DATA-");
}

type Phase = "open" | "reconnecting" | "closing" | "closed";

class DeepgramRealtimeSession implements RealtimeTranscriptionSession {
  private readonly events = new EventChannel<RealtimeTranscriptionEvent>(MAX_UNREAD_EVENTS, () =>
    failure("too_large", { reason: "unread_events", max_events: MAX_UNREAD_EVENTS }),
  );
  private phase: Phase = "open";
  private queued: Uint8Array[] = [];
  private queuedBytes = 0;
  private sentThisInterval = false;
  private finalizeOnReopen = false;
  private turn: string[] = [];
  private turnBytes = 0;
  private attempts = 0;
  private openedAt = Date.now();
  private keepAlive: ReturnType<typeof setInterval> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closing: { promise: Promise<void>; resolve: () => void } | undefined;

  constructor(
    private ws: WebSocket,
    private readonly config: StreamConfig,
    private readonly signal: AbortSignal | undefined,
  ) {
    signal?.addEventListener("abort", this.onAbort, { once: true });
    this.attach(ws);
  }

  [Symbol.asyncIterator](): AsyncIterator<RealtimeTranscriptionEvent> {
    return this.events[Symbol.asyncIterator]();
  }

  sendAudio(chunk: Uint8Array): void {
    if (!(chunk instanceof Uint8Array)) {
      throw failure("invalid_request", { reason: "data_not_bytes" });
    }
    this.requireOpen();
    if (chunk.byteLength === 0) return;
    this.sentThisInterval = true;
    if (this.phase === "reconnecting") this.enqueue(chunk.slice());
    else this.transmit(chunk);
  }

  finalize(): void {
    this.requireOpen();
    this.sentThisInterval = true;
    if (this.phase === "reconnecting") {
      this.finalizeOnReopen = true;
      return;
    }
    this.transmit(JSON.stringify({ type: "Finalize" }));
  }

  close(): Promise<void> {
    if (this.closing !== undefined) return this.closing.promise;
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    this.closing = { promise, resolve };
    if (this.phase === "open") {
      this.phase = "closing";
      this.transmit(JSON.stringify({ type: "CloseStream" }));
      this.timer = setTimeout(this.onCloseTimeout, this.config.closeTimeoutMs);
    } else if (this.phase === "reconnecting") {
      this.flushTurn();
      this.finish(undefined);
    } else {
      resolve();
    }
    return promise;
  }

  private requireOpen(): void {
    if (this.phase === "closing" || this.phase === "closed") {
      throw failure("invalid_request", { reason: "session_closed" });
    }
  }

  private attach(ws: WebSocket): void {
    this.ws = ws;
    this.openedAt = Date.now();
    ws.onmessage = (event) => this.onMessage(ws, event.data);
    ws.onclose = (event) => this.onClose(ws, event.code, event.reason);
    // Node's WebSocket always follows an error with a close event, which carries the code.
    ws.onerror = null;
    clearInterval(this.keepAlive);
    this.keepAlive = setInterval(this.onKeepAliveTick, this.config.keepAliveIntervalMs);
    this.keepAlive.unref?.();
  }

  private readonly onKeepAliveTick = (): void => {
    if (this.phase === "open" && !this.sentThisInterval) {
      this.transmit(JSON.stringify({ type: "KeepAlive" }));
    }
    this.sentThisInterval = false;
  };

  private transmit(data: Uint8Array | string): void {
    const bytes = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
    if (this.ws.bufferedAmount + bytes > this.config.maxBufferedBytes) {
      this.finish(
        failure("send_buffer_full", {
          buffered_bytes: this.ws.bufferedAmount,
          chunk_bytes: bytes,
          max_buffered_bytes: this.config.maxBufferedBytes,
        }),
      );
      return;
    }
    this.ws.send(data);
  }

  private enqueue(chunk: Uint8Array): void {
    this.queued.push(chunk);
    this.queuedBytes += chunk.byteLength;
    let dropped = 0;
    while (this.queuedBytes > this.config.maxQueuedAudioBytes && this.queued.length > 0) {
      const oldest = this.queued.shift() as Uint8Array;
      this.queuedBytes -= oldest.byteLength;
      dropped += oldest.byteLength;
    }
    if (dropped > 0) this.events.push({ type: "audio_dropped", bytes: dropped });
  }

  private onMessage(ws: WebSocket, data: unknown): void {
    if (ws !== this.ws || this.phase === "closed" || typeof data !== "string") return;
    let message: JsonRecord;
    try {
      message = record(JSON.parse(data));
    } catch {
      this.finish(failure("invalid_response", { reason: "frame_is_not_json" }));
      return;
    }
    try {
      this.dispatch(message);
    } catch (err) {
      this.finish(err instanceof VoiceProviderFailure ? err : failure("invalid_response"));
    }
  }

  /** Handlers by message type; types this client does not read (`ConfigureSuccess`, later additions) are skipped. */
  private readonly handlers: Readonly<Record<string, (message: JsonRecord) => void>> = {
    Results: (message) => this.onResults(message),
    UtteranceEnd: (message) => {
      const lastWordEnd = numberOr(message.last_word_end, -1);
      this.events.push({ type: "utterance_end", lastWordEndSeconds: lastWordEnd });
      // OpenClaw ignores an UtteranceEnd with no word before it (last_word_end -1).
      if (lastWordEnd >= 0) this.flushTurn();
    },
    SpeechStarted: (message) =>
      this.events.push({
        type: "speech_started",
        timestampSeconds: numberOr(message.timestamp, 0),
      }),
    Metadata: (message) =>
      this.events.push({
        type: "metadata",
        ...(typeof message.request_id === "string" ? { requestId: message.request_id } : {}),
        ...(typeof message.duration === "number" ? { durationSeconds: message.duration } : {}),
      }),
    Error: (message) => this.onProviderError(message),
  };

  private dispatch(message: JsonRecord): void {
    const handler = typeof message.type === "string" ? this.handlers[message.type] : undefined;
    handler?.(message);
  }

  private onResults(message: JsonRecord): void {
    const transcript = transcriptOf(message);
    if (transcript === undefined || transcript.type !== "transcript") return;
    this.events.push(transcript);
    if (transcript.isFinal && transcript.text !== "") this.extendTurn(transcript.text);
    if (transcript.speechFinal || transcript.fromFinalize) this.flushTurn();
  }

  private onProviderError(message: JsonRecord): void {
    const nested = record(message.error);
    const text = [message.description, message.message, nested.message].find(
      (value): value is string => typeof value === "string" && value !== "",
    );
    this.events.push({
      type: "provider_error",
      ...(typeof message.variant === "string" ? { variant: message.variant } : {}),
      description: redactSecret(text ?? "Deepgram error", this.config.apiKey).slice(0, 300),
    });
  }

  private extendTurn(text: string): void {
    this.turnBytes += Buffer.byteLength(text) + 1;
    if (this.turnBytes > MAX_TURN_BYTES) {
      this.finish(failure("too_large", { reason: "turn_text", max_bytes: MAX_TURN_BYTES }));
      return;
    }
    this.turn.push(text);
  }

  private flushTurn(): void {
    if (this.turn.length > 0) this.events.push({ type: "turn", text: this.turn.join(" ") });
    this.turn = [];
    this.turnBytes = 0;
  }

  private onClose(ws: WebSocket, code: number, rawReason: string): void {
    if (ws !== this.ws || this.phase === "closed") return;
    const reason = redactSecret(rawReason, this.config.apiKey).slice(0, 300);
    if (this.phase === "closing") {
      this.flushTurn();
      const clean = code === 1000 || code === 1005;
      this.finish(
        clean
          ? undefined
          : failure("connection_closed", { close_code: code, close_reason: reason }),
      );
      return;
    }
    if (Date.now() - this.openedAt >= STABLE_CONNECTION_MS) this.attempts = 0;
    if (isPermanentClose(code, reason) || this.attempts >= this.config.maxReconnectAttempts) {
      this.finish(
        failure("connection_closed", {
          close_code: code,
          close_reason: reason,
          reconnect_attempts: this.attempts,
        }),
      );
      return;
    }
    this.attempts += 1;
    this.phase = "reconnecting";
    clearInterval(this.keepAlive);
    this.events.push({
      type: "disconnected",
      closeCode: code,
      closeReason: reason,
      attempt: this.attempts,
    });
    this.flushTurn();
    this.scheduleReconnect({ code, reason });
  }

  private scheduleReconnect(last: { code: number; reason: string }): void {
    const delay = Math.min(
      this.config.reconnectDelayMs * 2 ** (this.attempts - 1),
      MAX_RECONNECT_DELAY_MS,
    );
    this.timer = setTimeout(() => void this.reconnect(last), delay);
  }

  private async reconnect(last: { code: number; reason: string }): Promise<void> {
    let ws: WebSocket;
    try {
      ws = await openSocket(this.config, this.signal);
    } catch (err) {
      if (this.phase !== "reconnecting") return;
      if (this.attempts >= this.config.maxReconnectAttempts) {
        const cause = err instanceof VoiceProviderFailure ? err.code : "unknown";
        this.finish(
          failure("connection_closed", {
            close_code: last.code,
            close_reason: last.reason,
            reconnect_attempts: this.attempts,
            last_attempt: cause,
          }),
        );
        return;
      }
      this.attempts += 1;
      this.scheduleReconnect(last);
      return;
    }
    if (this.phase !== "reconnecting") return ws.close(1000);
    this.phase = "open";
    this.attach(ws);
    this.events.push({ type: "reconnected", attempt: this.attempts });
    this.flushQueue();
  }

  private flushQueue(): void {
    const queued = this.queued;
    this.queued = [];
    this.queuedBytes = 0;
    for (const chunk of queued) this.transmit(chunk);
    if (this.finalizeOnReopen) this.transmit(JSON.stringify({ type: "Finalize" }));
    this.finalizeOnReopen = false;
  }

  private readonly onCloseTimeout = (): void => {
    this.finish(failure("timeout", { phase: "close", timeout_ms: this.config.closeTimeoutMs }));
  };

  private readonly onAbort = (): void => {
    this.finish(failure("aborted"));
  };

  /** Settle the session: end the stream, or fail it with `outcome`, and shut the socket. */
  private finish(outcome: VoiceProviderFailure | undefined): void {
    if (this.phase === "closed") return;
    this.phase = "closed";
    clearInterval(this.keepAlive);
    clearTimeout(this.timer);
    this.signal?.removeEventListener("abort", this.onAbort);
    this.queued = [];
    this.queuedBytes = 0;
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close(1000);
    }
    if (outcome === undefined) this.events.end();
    else this.events.fail(outcome);
    this.closing?.resolve();
  }
}

/**
 * Build a realtime transcriber over Deepgram's streaming `/listen` WebSocket. Each call opens a
 * session and resolves once the connection is open.
 *
 * Throws at build time when neither `apiKey` nor `DEEPGRAM_API_KEY` is set, on a base URL that is
 * not http, https, ws or wss (http and https are turned into ws and wss), an `encoding` without a
 * `sampleRate`, or a limit that is not a positive integer.
 */
export function createDeepgramRealtimeTranscriber(
  opts: DeepgramRealtimeTranscriberOptions = {},
): RealtimeTranscriber {
  const config = resolveStream(opts);
  return async (options: RealtimeSessionCallOptions = {}) => {
    const ws = await openSocket(config, options.signal);
    return new DeepgramRealtimeSession(ws, config, options.signal);
  };
}
