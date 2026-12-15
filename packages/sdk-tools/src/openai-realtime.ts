/**
 * A spoken conversation with one of OpenAI's realtime models over its WebSocket,
 * `wss://api.openai.com/v1/realtime` (https://developers.openai.com/api/docs/guides/realtime-websocket
 * and the client and server event references under
 * https://developers.openai.com/api/reference/resources/realtime, read 2026-12-15), with Node's own
 * `WebSocket` (Node 22+): no dependency.
 *
 * The model hears and speaks, so there is no separate transcription or speech step, and it calls
 * the same {@link CustomTool} an agent has. A tool runs here, in this process: its result goes back
 * as a `function_call_output` item and one `response.create` asks for the spoken answer. The API
 * allows one response at a time, so that request waits for a response in progress to end.
 */

import type { CustomTool } from "loopzero-sdk";

import {
  redactSecret,
  requireNonEmpty,
  type VoiceFailureDetail,
  VoiceProviderFailure,
} from "./internal/audio-api.js";
import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import { openVoiceSocket, voiceSocketUrl } from "./internal/voice-socket.js";

/** The only PCM rate the API takes and returns: mono, 16-bit, little-endian, at 24 kHz. */
export const REALTIME_VOICE_SAMPLE_RATE = 24_000;

/** What a {@link RealtimeVoice} reports. */
export type RealtimeVoiceEvent =
  /** The speaker started talking: stop any playback. */
  | { readonly type: "speech_started" }
  /** What the speaker said. Only with `inputTranscription`. */
  | { readonly type: "input_transcript"; readonly text: string }
  /** A piece of the answer: PCM at {@link REALTIME_VOICE_SAMPLE_RATE}. */
  | { readonly type: "audio"; readonly audio: Uint8Array; readonly itemId: string }
  /** The words of the answer, once it has all been spoken. */
  | { readonly type: "transcript"; readonly text: string }
  | {
      readonly type: "tool_call";
      readonly callId: string;
      readonly name: string;
      readonly arguments: string;
    }
  | {
      readonly type: "tool_result";
      readonly callId: string;
      readonly name: string;
      readonly output: string;
      readonly isError: boolean;
    }
  /**
   * A response ended, or (`failed`) was refused before it started. One with `toolCalls` is followed
   * by the response that uses their results, so an answer is over at the first one without any.
   */
  | {
      readonly type: "response_done";
      readonly status: "completed" | "cancelled" | "failed" | "incomplete";
      readonly toolCalls: number;
    }
  /** Something failed and the session goes on, unless `closed` follows. */
  | { readonly type: "error"; readonly error: VoiceProviderFailure }
  /** The connection ended, by `close()` or by the server. Nothing follows. */
  | { readonly type: "closed"; readonly code: number; readonly reason: string };

/** A realtime conversation. */
export interface RealtimeVoice {
  /** The rate of the PCM it takes and returns, in Hz: mono, 16-bit, little-endian. */
  readonly sampleRate: number;
  /** Opens the session and resolves once the server accepted its settings. Call it once. */
  connect(options?: { signal?: AbortSignal }): Promise<void>;
  /** Sends a piece of the speaker's audio: PCM at {@link REALTIME_VOICE_SAMPLE_RATE}. */
  send(audio: Uint8Array): void;
  /**
   * Asks for an answer: to `text`, or without it to the audio sent so far. The second needs
   * `turnDetection: "manual"`, since otherwise the server decides when a turn ended.
   */
  answer(text?: string): void;
  /**
   * Stops the answer in progress. `playedMs` is how much of its audio the listener heard: the rest
   * is then removed from the conversation, so the model knows where it was cut.
   */
  interrupt(options?: { playedMs?: number }): void;
  /** Adds a listener and returns what removes it. */
  on(listener: (event: RealtimeVoiceEvent) => void): () => void;
  /** Ends the session and aborts the tools still running. */
  close(): Promise<void>;
}

/** Options for {@link createOpenAiRealtimeVoice}. */
export interface OpenAiRealtimeVoiceOptions {
  /** OpenAI API key. Required, never read from the environment. */
  apiKey: string;
  /** Realtime model id, such as `gpt-realtime-2.1`. */
  model: string;
  /** The system prompt. */
  instructions?: string;
  /**
   * Tools the model may call, run in this process. An agent's hooks, permissions and budget do not
   * apply here: pass only tools the speaker may use.
   */
  tools?: readonly CustomTool[];
  /** The `context` and `threadId` given to each tool handler. */
  toolContext?: { readonly context?: unknown; readonly threadId?: string };
  /** Voice id, such as `marin`. Omitted ⇒ the API's default. */
  voice?: string;
  /**
   * Who ends a turn. `server` (default): the server hears the silence, answers, and stops its
   * answer when the speaker talks over it. `manual`: {@link RealtimeVoice.answer} does.
   */
  turnDetection?: "server" | "manual";
  /** Also transcribe the speaker, with this model, for `input_transcript`. Omitted ⇒ off. */
  inputTranscription?: { readonly model: string; readonly language?: string };
  /** API root. Omitted ⇒ {@link OPENAI_REALTIME_BASE_URL}. */
  baseUrl?: string;
  /** Deadline of the handshake and of the session settings together. Omitted ⇒ 10 000 ms. */
  connectTimeoutMs?: number;
  /** Ceiling of the socket's unsent bytes; past it the session ends. Omitted ⇒ 1 MiB. */
  maxBufferedBytes?: number;
}

/** OpenAI's API root. */
export const OPENAI_REALTIME_BASE_URL = "https://api.openai.com/v1";

const FACTORY = "createOpenAiRealtimeVoice";
const ERROR_TEXT_CHARS = 300;
const CANCEL_EVENT_ID = "cancel";

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null ? (value as JsonRecord) : {};
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function failure(code: VoiceProviderFailure["code"], detail: VoiceFailureDetail = {}) {
  return new VoiceProviderFailure("realtime", code, detail);
}

/** The `session` of `session.update`, in the API's GA shape. */
function sessionSettings(opts: OpenAiRealtimeVoiceOptions): JsonRecord {
  const format = { type: "audio/pcm", rate: REALTIME_VOICE_SAMPLE_RATE };
  const tools = opts.tools ?? [];
  return {
    type: "realtime",
    output_modalities: ["audio"],
    ...(opts.instructions === undefined ? {} : { instructions: opts.instructions }),
    audio: {
      input: {
        format,
        turn_detection: opts.turnDetection === "manual" ? null : { type: "server_vad" },
        ...(opts.inputTranscription === undefined
          ? {}
          : { transcription: opts.inputTranscription }),
      },
      output: { format, ...(opts.voice === undefined ? {} : { voice: opts.voice }) },
    },
    ...(tools.length === 0
      ? {}
      : {
          tools: tools.map((tool) => ({
            type: "function",
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
          })),
          tool_choice: "auto",
        }),
  };
}

/** A tool's result as the text `function_call_output` takes; what is not text is named. */
function outputText(result: Awaited<ReturnType<CustomTool["handler"]>>): string {
  if (typeof result === "string") return result;
  return result
    .map((block) => (block.type === "text" ? block.text : `[${block.type} omitted]`))
    .join("\n");
}

function parseArguments(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw === "" ? "{}" : raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

interface ToolCall {
  readonly callId: string;
  readonly name: string;
  readonly arguments: string;
}

function toolCallsOf(response: JsonRecord): ToolCall[] {
  if (response.status !== "completed" || !Array.isArray(response.output)) return [];
  return response.output
    .map(record)
    .filter((item) => item.type === "function_call")
    .map((item) => ({
      callId: text(item.call_id),
      name: text(item.name),
      arguments: text(item.arguments),
    }));
}

interface VoiceConfig {
  readonly url: string;
  readonly apiKey: string;
  readonly session: JsonRecord;
  readonly tools: readonly CustomTool[];
  readonly toolContext: NonNullable<OpenAiRealtimeVoiceOptions["toolContext"]>;
  readonly manualTurns: boolean;
  readonly connectTimeoutMs: number;
  readonly maxBufferedBytes: number;
}

class OpenAiRealtimeVoice implements RealtimeVoice {
  readonly sampleRate = REALTIME_VOICE_SAMPLE_RATE;
  private readonly listeners = new Set<(event: RealtimeVoiceEvent) => void>();
  private readonly running = new AbortController();
  private ws: WebSocket | undefined;
  private phase: "new" | "connecting" | "open" | "closed" = "new";
  private ready: ((outcome: VoiceProviderFailure | undefined) => void) | undefined;
  /** The `response.create` the server has not started yet, by its event id. */
  private requested: string | undefined;
  private requests = 0;
  private responding = false;
  private answerWanted = false;
  private playing: { readonly itemId: string; readonly contentIndex: number } | undefined;
  private ended: Promise<void> | undefined;
  private onEnded: (() => void) | undefined;

  constructor(private readonly config: VoiceConfig) {}

  on(listener: (event: RealtimeVoiceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async connect(options: { signal?: AbortSignal } = {}): Promise<void> {
    if (this.phase !== "new") throw failure("invalid_request", { reason: "already_connected" });
    this.phase = "connecting";
    const deadline = AbortSignal.timeout(this.config.connectTimeoutMs);
    const signal =
      options.signal === undefined ? deadline : AbortSignal.any([deadline, options.signal]);
    try {
      const ws = await openVoiceSocket(
        {
          operation: "realtime",
          url: this.config.url,
          authorization: `Bearer ${this.config.apiKey}`,
          connectTimeoutMs: this.config.connectTimeoutMs,
        },
        signal,
      );
      this.attach(ws);
      await this.settings(signal);
    } catch (error) {
      this.finish(1000, "connect failed", false);
      throw deadline.aborted && options.signal?.aborted !== true
        ? failure("timeout", { phase: "connect", timeout_ms: this.config.connectTimeoutMs })
        : error;
    }
    this.phase = "open";
  }

  send(audio: Uint8Array): void {
    this.requireOpen();
    if (!(audio instanceof Uint8Array)) {
      throw failure("invalid_request", { reason: "data_not_bytes" });
    }
    if (audio.byteLength === 0) return;
    this.transmit({
      type: "input_audio_buffer.append",
      audio: Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength).toString("base64"),
    });
  }

  answer(prompt?: string): void {
    this.requireOpen();
    if (prompt !== undefined) {
      this.transmit({
        type: "conversation.item.create",
        item: { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] },
      });
    } else if (this.config.manualTurns) {
      this.transmit({ type: "input_audio_buffer.commit" });
    } else {
      throw failure("invalid_request", { reason: "server_decides_the_turns" });
    }
    this.requestResponse();
  }

  interrupt(options: { playedMs?: number } = {}): void {
    this.requireOpen();
    if (this.responding || this.requested !== undefined) {
      this.transmit({ type: "response.cancel", event_id: CANCEL_EVENT_ID });
    }
    if (options.playedMs !== undefined && this.playing !== undefined) {
      this.transmit({
        type: "conversation.item.truncate",
        item_id: this.playing.itemId,
        content_index: this.playing.contentIndex,
        audio_end_ms: Math.max(0, Math.round(options.playedMs)),
      });
    }
    this.playing = undefined;
  }

  async close(): Promise<void> {
    if (this.ws === undefined || this.phase === "closed") {
      this.phase = "closed";
      return;
    }
    this.finish(1000, "");
    await this.ended;
  }

  private attach(ws: WebSocket): void {
    this.ws = ws;
    this.ended = new Promise((resolve) => {
      this.onEnded = resolve;
    });
    ws.onmessage = (event) => this.onMessage(event.data);
    ws.onclose = (event) => {
      this.finish(event.code, event.reason);
      this.onEnded?.();
    };
    // Node's WebSocket always follows an error with a close event, which carries the code.
    ws.onerror = null;
  }

  /** Sends the settings and resolves at `session.updated`; an `error` before it is the answer. */
  private settings(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const onAbort = () => this.ready?.(failure("aborted"));
      this.ready = (outcome) => {
        this.ready = undefined;
        signal.removeEventListener("abort", onAbort);
        if (outcome === undefined) resolve();
        else reject(outcome);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.transmit({ type: "session.update", session: this.config.session });
    });
  }

  private requireOpen(): void {
    if (this.phase === "open") return;
    throw failure("invalid_request", {
      reason: this.phase === "closed" ? "session_closed" : "not_connected",
    });
  }

  private transmit(event: JsonRecord): void {
    const ws = this.ws;
    if (ws === undefined || ws.readyState !== WebSocket.OPEN) return;
    const data = JSON.stringify(event);
    if (ws.bufferedAmount + data.length > this.config.maxBufferedBytes) {
      this.emit({
        type: "error",
        error: failure("send_buffer_full", {
          buffered_bytes: ws.bufferedAmount,
          max_buffered_bytes: this.config.maxBufferedBytes,
        }),
      });
      this.finish(1000, "send buffer full");
      return;
    }
    ws.send(data);
  }

  /** One response at a time: while one is in progress the request waits for its `response.done`. */
  private requestResponse(): void {
    if (this.responding || this.requested !== undefined) {
      this.answerWanted = true;
      return;
    }
    this.answerWanted = false;
    this.requests += 1;
    this.requested = `response-${this.requests}`;
    this.transmit({ type: "response.create", event_id: this.requested });
  }

  private emit(event: RealtimeVoiceEvent): void {
    if (event.type === "error" && this.listeners.size === 0) {
      process.emitWarning(event.error.message, { code: "LOOPZERO_REALTIME_VOICE" });
    }
    for (const listener of this.listeners) listener(event);
  }

  private onMessage(data: unknown): void {
    if (this.phase === "closed" || typeof data !== "string") return;
    let event: JsonRecord;
    try {
      event = record(JSON.parse(data));
    } catch {
      this.emit({
        type: "error",
        error: failure("invalid_response", { reason: "frame_is_not_json" }),
      });
      return;
    }
    this.handlers[text(event.type)]?.(event);
  }

  private readonly handlers: Readonly<Record<string, (event: JsonRecord) => void>> = {
    "session.updated": () => this.ready?.(undefined),
    error: (event) => this.onErrorEvent(record(event.error)),
    "input_audio_buffer.speech_started": () => this.emit({ type: "speech_started" }),
    "conversation.item.input_audio_transcription.completed": (event) =>
      this.emit({ type: "input_transcript", text: text(event.transcript).trim() }),
    "response.created": () => {
      this.requested = undefined;
      this.responding = true;
    },
    "response.output_audio.delta": (event) => {
      const itemId = text(event.item_id);
      const contentIndex = typeof event.content_index === "number" ? event.content_index : 0;
      this.playing = { itemId, contentIndex };
      const audio = new Uint8Array(Buffer.from(text(event.delta), "base64"));
      this.emit({ type: "audio", audio, itemId });
    },
    "response.output_audio_transcript.done": (event) =>
      this.emit({ type: "transcript", text: text(event.transcript) }),
    "response.done": (event) => this.onResponseDone(record(event.response)),
  };

  private onErrorEvent(cause: JsonRecord): void {
    const error = this.upstream(cause);
    if (this.ready !== undefined) {
      this.ready(error);
      return;
    }
    // The response ended, or the server stopped it for new speech, before the cancel arrived.
    if (cause.event_id === CANCEL_EVENT_ID) return;
    const refused = this.requested !== undefined && cause.event_id === this.requested;
    if (refused) this.requested = undefined;
    if (refused && cause.code === "conversation_already_has_active_response") {
      // The server started a response of its own first: ours follows its `response.done`.
      this.responding = true;
      this.answerWanted = true;
      return;
    }
    this.emit({ type: "error", error });
    if (refused) this.emit({ type: "response_done", status: "failed", toolCalls: 0 });
  }

  private onResponseDone(response: JsonRecord): void {
    this.responding = false;
    this.requested = undefined;
    const calls = toolCallsOf(response);
    const status = response.status;
    if (status === "failed") {
      const cause = record(record(response.status_details).error);
      this.emit({ type: "error", error: this.upstream(cause) });
    }
    if (this.answerWanted) this.requestResponse();
    this.emit({
      type: "response_done",
      status:
        status === "cancelled" || status === "failed" || status === "incomplete"
          ? status
          : "completed",
      toolCalls: calls.length,
    });
    if (calls.length > 0) void this.runTools(calls);
  }

  /** Runs the calls of one response together, then asks once for the answer that uses them. */
  private async runTools(calls: readonly ToolCall[]): Promise<void> {
    const results = await Promise.all(
      calls.map(async (call) => {
        this.emit({ type: "tool_call", ...call });
        return { call, ...(await this.runTool(call)) };
      }),
    );
    if (this.running.signal.aborted) return;
    for (const { call, output, isError } of results) {
      this.transmit({
        type: "conversation.item.create",
        item: { type: "function_call_output", call_id: call.callId, output },
      });
      this.emit({ type: "tool_result", callId: call.callId, name: call.name, output, isError });
    }
    this.requestResponse();
  }

  /** Never rejects: what went wrong is the result the model gets. */
  private async runTool(call: ToolCall): Promise<{ output: string; isError: boolean }> {
    const wrong = (message: string) => ({ output: `Error: ${message}`, isError: true });
    const tool = this.config.tools.find((candidate) => candidate.name === call.name);
    if (tool === undefined) return wrong(`there is no tool named ${call.name}`);
    const input = parseArguments(call.arguments);
    if (input === undefined) return wrong("the arguments are not a JSON object");
    try {
      const context = { ...this.config.toolContext, signal: this.running.signal };
      return { output: outputText(await tool.handler(input, context)), isError: false };
    } catch (error) {
      return wrong(error instanceof Error ? error.message : String(error));
    }
  }

  private upstream(error: JsonRecord): VoiceProviderFailure {
    const message = redactSecret(text(error.message), this.config.apiKey);
    const code = text(error.code) || text(error.type);
    return failure("upstream_error", {
      ...(code === "" ? {} : { provider_code: code }),
      ...(message === "" ? {} : { provider_message: message.slice(0, ERROR_TEXT_CHARS) }),
    });
  }

  private finish(code: number, reason: string, report = true): void {
    if (this.phase === "closed") return;
    this.phase = "closed";
    this.running.abort(failure("aborted", { reason: "session_closed" }));
    this.ready?.(failure("connection_closed", { close_code: code, close_reason: reason }));
    this.ws?.close();
    if (report) this.emit({ type: "closed", code, reason });
  }
}

/**
 * Build a realtime voice over OpenAI's Realtime API. Nothing connects until
 * {@link RealtimeVoice.connect}, which rejects with a {@link VoiceProviderFailure}
 * (`operation: "realtime"`): `connect_failed` for a refused handshake, whose HTTP status Node does
 * not expose, `upstream_error` for settings the API refuses, and `timeout`.
 *
 * A dropped connection is not reopened: the API keeps no session to return to. OpenAI ends a
 * session after 60 minutes.
 *
 * @example
 * ```ts
 * const voice = createOpenAiRealtimeVoice({ apiKey, model: "gpt-realtime-2.1", tools: [orders] });
 * voice.on((event) => {
 *   if (event.type === "audio") speaker.write(event.audio);
 *   if (event.type === "speech_started") speaker.stop();
 * });
 * await voice.connect();
 * microphone.on("data", (pcm) => voice.send(pcm));
 * ```
 */
export function createOpenAiRealtimeVoice(opts: OpenAiRealtimeVoiceOptions): RealtimeVoice {
  const url = voiceSocketUrl(FACTORY, opts.baseUrl ?? OPENAI_REALTIME_BASE_URL, "/realtime");
  url.searchParams.set("model", requireNonEmpty(FACTORY, "model", opts.model).trim());
  return new OpenAiRealtimeVoice({
    url: url.toString(),
    apiKey: requireNonEmpty(FACTORY, "apiKey", opts.apiKey).trim(),
    session: sessionSettings(opts),
    tools: opts.tools ?? [],
    toolContext: opts.toolContext ?? {},
    manualTurns: opts.turnDetection === "manual",
    connectTimeoutMs: requirePositiveInteger(
      FACTORY,
      "connectTimeoutMs",
      opts.connectTimeoutMs ?? 10_000,
    ),
    maxBufferedBytes: requirePositiveInteger(
      FACTORY,
      "maxBufferedBytes",
      opts.maxBufferedBytes ?? 1024 * 1024,
    ),
  });
}
