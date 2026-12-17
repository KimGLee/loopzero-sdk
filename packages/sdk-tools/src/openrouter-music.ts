/**
 * A music provider for `music_generate` (OC-64): Google Lyria 3 through OpenRouter.
 *
 * OpenRouter serves `google/lyria-3-pro-preview` and `google/lyria-3-clip-preview` as chat models
 * whose output modalities include audio (`GET /models?output_modalities=audio`, read 2026-12-01).
 * A track is asked for with `POST /chat/completions`, `modalities: ["text", "audio"]`,
 * `audio: { format }` and `stream: true`: audio output only streams. The answer is a server-sent
 * event stream whose `choices[0].delta.audio.data` fields are consecutive slices of one base64
 * encoding, and whose `delta.audio.transcript` carries the lyrics as sung.
 *
 * The stream is decoded as it arrives, on base64 quartet boundaries, and refused as `too_large`
 * the moment the decoded audio would pass `maxAudioBytes`. One request spans the generation, so the
 * whole of it runs under `timeoutMs`; aborting the caller's signal closes the stream, which ends
 * the generation on OpenRouter's side as well.
 */

import { Buffer } from "node:buffer";

import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import {
  asMediaFailure,
  type MediaCallOptions,
  type MediaEndpointOptions,
  MediaGenerationFailure,
  operationSignal,
  providerMessage,
  providerRequest,
  type ResolvedMediaEndpoint,
  requireModelId,
  resolveMediaEndpoint,
} from "./internal/media-job-http.js";
import type { GeneratedMusic, MusicGenerationRequest, MusicGenerator } from "./music-generate.js";
import { OPENROUTER_MEDIA_BASE_URL } from "./openrouter-video.js";

/** Default ceiling on the track read back: 32 MiB, room for three minutes of 48 kHz stereo mp3. */
export const DEFAULT_MAX_MUSIC_BYTES = 32 * 1024 * 1024;

/** Default deadline of one track: 5 minutes, the music default OpenClaw documents. */
export const DEFAULT_MUSIC_TIMEOUT_MS = 300_000;

/** Bytes an event line may carry beyond its base64 payload: the JSON envelope around it. */
const EVENT_ENVELOPE_BYTES = 64 * 1024;

/** Options for {@link createOpenRouterMusicGenerator}. */
export interface OpenRouterMusicOptions extends Omit<MediaEndpointOptions, "pollIntervalMs"> {
  /** Music model. Omitted ⇒ `google/lyria-3-clip-preview` (a 30-second clip). */
  model?: string;
  /** API root. Omitted ⇒ {@link OPENROUTER_MEDIA_BASE_URL}. */
  baseUrl?: string;
  /** Largest track read back. Omitted ⇒ {@link DEFAULT_MAX_MUSIC_BYTES}. */
  maxAudioBytes?: number;
}

/** The body this backend posts to `/chat/completions`. */
export interface OpenRouterMusicRequestBody {
  model: string;
  messages: [{ role: "user"; content: string }];
  modalities: ["text", "audio"];
  audio: { format: "mp3" | "wav" };
  stream: true;
}

/**
 * The prompt the model receives: the description, then the request's options spelled out, since
 * the chat API has no field for lyrics, instrumental or length.
 */
function musicPrompt(request: MusicGenerationRequest): string {
  const lyrics = validMusicLyrics(request);
  const parts = [request.prompt.trim()];
  if (request.instrumental === true) {
    parts.push("Instrumental only: no vocals and no spoken words.");
  }
  if (lyrics !== "") parts.push(`Sing these lyrics:\n${lyrics}`);
  if (request.durationSeconds !== undefined) {
    parts.push(`Length: about ${Math.round(request.durationSeconds)} seconds.`);
  }
  return parts.join("\n\n");
}

/** Refuse a request no provider can honour; returns the trimmed lyrics (`""` when none). */
export function validMusicLyrics(request: MusicGenerationRequest): string {
  if (typeof request.prompt !== "string" || request.prompt.trim() === "") {
    throw new MediaGenerationFailure("music", "invalid_request", { reason: "empty_prompt" });
  }
  const lyrics = request.lyrics?.trim() ?? "";
  if (request.instrumental === true && lyrics !== "") {
    throw new MediaGenerationFailure("music", "invalid_request", {
      reason: "lyrics_with_instrumental",
    });
  }
  const { durationSeconds } = request;
  if (durationSeconds !== undefined && !(Number.isFinite(durationSeconds) && durationSeconds > 0)) {
    throw new MediaGenerationFailure("music", "invalid_request", {
      reason: "duration_not_positive",
      duration_seconds: durationSeconds,
    });
  }
  return lyrics;
}

/** The chat completion body for one track; a format other than mp3 or wav is refused. */
function musicRequestBody(
  model: string,
  request: MusicGenerationRequest,
): OpenRouterMusicRequestBody {
  const format = request.format ?? "mp3";
  if (format !== "mp3" && format !== "wav") {
    throw new MediaGenerationFailure("music", "invalid_request", {
      reason: "unsupported_format",
      format: String(format),
    });
  }
  return {
    model,
    messages: [{ role: "user", content: musicPrompt(request) }],
    modalities: ["text", "audio"],
    audio: { format },
    stream: true,
  };
}

/**
 * Build a music generator over OpenRouter's streaming chat completions.
 *
 * Throws at build time on a missing key, a base URL that is not http(s), or a limit that is not a
 * positive integer. Each call rejects with a {@link MediaGenerationFailure} (`operation: "music"`):
 * an HTTP error, `job_failed` when the stream carries an error event, `invalid_response` on a
 * malformed event or a stream that ends without `[DONE]`, `empty_media`, `too_large`, `timeout` or
 * `aborted`.
 */
export function createOpenRouterMusicGenerator(opts: OpenRouterMusicOptions): MusicGenerator {
  const { endpoint, model, maxAudioBytes } = resolveMusicProvider(
    "createOpenRouterMusicGenerator",
    opts,
    { baseUrl: opts.baseUrl ?? OPENROUTER_MEDIA_BASE_URL, authScheme: "Bearer" },
    opts.model ?? "google/lyria-3-clip-preview",
  );

  return async (request, options: MediaCallOptions = {}): Promise<GeneratedMusic> => {
    const body = musicRequestBody(model, request);
    return postMusicRequest(
      endpoint,
      options,
      { path: "/chat/completions", json: body, accept: "text/event-stream" },
      async (response) => {
        const { audio, transcript } = await readAudioStream(response, maxAudioBytes);
        if (audio.length === 0) throw new MediaGenerationFailure("music", "empty_media");
        return {
          audio,
          mimeType: body.audio.format === "mp3" ? "audio/mpeg" : "audio/wav",
          model,
          ...(transcript === "" ? {} : { lyrics: transcript }),
        };
      },
    );
  };
}

/** What a music factory resolves at build time: the endpoint, the model and the size ceiling. */
export function resolveMusicProvider(
  factory: string,
  opts: Omit<MediaEndpointOptions, "pollIntervalMs"> & { maxAudioBytes?: number },
  auth: { baseUrl: string; authScheme: "Bearer" | "Key" | { header: string } },
  model: string,
): { endpoint: ResolvedMediaEndpoint; model: string; maxAudioBytes: number } {
  return {
    endpoint: resolveMediaEndpoint(
      factory,
      "music",
      { ...opts, ...auth },
      DEFAULT_MUSIC_TIMEOUT_MS,
    ),
    model: requireModelId(factory, model),
    maxAudioBytes: requirePositiveInteger(
      factory,
      "maxAudioBytes",
      opts.maxAudioBytes ?? DEFAULT_MAX_MUSIC_BYTES,
    ),
  };
}

/**
 * POST one track request, which spans the whole generation, and read its answer with `read`. Any
 * error, the deadline and the caller's abort become a {@link MediaGenerationFailure}.
 */
export async function postMusicRequest(
  endpoint: ResolvedMediaEndpoint,
  options: MediaCallOptions,
  request: { path: string; json: unknown; accept: string },
  read: (response: Response) => Promise<GeneratedMusic>,
): Promise<GeneratedMusic> {
  const signal = operationSignal(endpoint.timeoutMs, options.signal);
  try {
    const response = await providerRequest(
      endpoint,
      {
        method: "POST",
        url: `${endpoint.baseUrl}${request.path}`,
        json: request.json,
        accept: request.accept,
        spansOperation: true,
      },
      signal,
    );
    return await read(response);
  } catch (err) {
    throw asMediaFailure(endpoint, err, signal);
  }
}

/** Accumulates the audio of a stream: decoded bytes, the undecoded base64 tail, the transcript. */
class AudioAccumulator {
  private readonly chunks: Uint8Array[] = [];
  private bytes = 0;
  private tail = "";
  transcript = "";

  constructor(private readonly maxBytes: number) {}

  /** Append one slice of the base64 stream, decoding every complete quartet. */
  addBase64(slice: string): void {
    if (!/^[A-Za-z0-9+/=]*$/.test(slice)) {
      throw new MediaGenerationFailure("music", "invalid_response", { reason: "audio_not_base64" });
    }
    const combined = this.tail + slice;
    const complete = combined.length - (combined.length % 4);
    this.tail = combined.slice(complete);
    this.decode(combined.slice(0, complete));
  }

  /** The whole track; a tail that is not a full quartet is a truncated encoding. */
  finish(): { audio: Uint8Array; transcript: string } {
    if (this.tail !== "") {
      throw new MediaGenerationFailure("music", "invalid_response", {
        reason: "audio_base64_truncated",
      });
    }
    return { audio: Buffer.concat(this.chunks, this.bytes), transcript: this.transcript };
  }

  private decode(quartets: string): void {
    if (quartets === "") return;
    const decoded = Buffer.from(quartets, "base64");
    if (this.bytes + decoded.length > this.maxBytes) {
      throw new MediaGenerationFailure("music", "too_large", {
        bytes_at_least: this.bytes + decoded.length,
        max_bytes: this.maxBytes,
      });
    }
    this.bytes += decoded.length;
    this.chunks.push(decoded);
  }
}

/** Handle one `data:` payload; true once the stream says `[DONE]`. */
function handleEvent(data: string, audio: AudioAccumulator): boolean {
  if (data === "[DONE]") return true;
  let event: {
    error?: unknown;
    choices?: { delta?: { audio?: { data?: unknown; transcript?: unknown } } }[];
  };
  try {
    event = JSON.parse(data) as typeof event;
  } catch {
    throw new MediaGenerationFailure("music", "invalid_response", { reason: "event_is_not_json" });
  }
  if (event.error !== undefined) {
    throw new MediaGenerationFailure("music", "job_failed", {
      provider_message: providerMessage(JSON.stringify({ error: event.error })),
    });
  }
  const delta = event.choices?.[0]?.delta?.audio;
  if (typeof delta?.data === "string") audio.addBase64(delta.data);
  if (typeof delta?.transcript === "string") audio.transcript += delta.transcript;
  return false;
}

/** Handle the complete lines of one read; true once one of them said `[DONE]`. */
function handleLines(lines: string[], audio: AudioAccumulator): boolean {
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("data:") && handleEvent(trimmed.slice("data:".length).trim(), audio)) {
      return true;
    }
  }
  return false;
}

/** Splits decoded text into lines, holding the unfinished last one; refuses one past `maxLine`. */
class LineBuffer {
  private pending = "";
  private readonly decoder = new TextDecoder();

  constructor(
    private readonly maxLine: number,
    private readonly maxBytes: number,
  ) {}

  /** The lines completed by `chunk`; with no chunk, the end of the stream, every line left. */
  push(chunk: Uint8Array | undefined): string[] {
    this.pending +=
      chunk === undefined ? this.decoder.decode() : this.decoder.decode(chunk, { stream: true });
    const lines = this.pending.split("\n");
    this.pending = chunk === undefined ? "" : (lines.pop() ?? "");
    if (this.pending.length > this.maxLine) {
      throw new MediaGenerationFailure("music", "too_large", {
        reason: "event_line_too_long",
        max_bytes: this.maxBytes,
      });
    }
    return lines;
  }
}

/** Read the event stream to `[DONE]`; a line longer than any legal event is refused. */
async function readAudioStream(
  response: Response,
  maxBytes: number,
): Promise<{ audio: Uint8Array; transcript: string }> {
  if (response.body === null) {
    throw new MediaGenerationFailure("music", "invalid_response", { reason: "no_body" });
  }
  const audio = new AudioAccumulator(maxBytes);
  const lines = new LineBuffer(Math.ceil(maxBytes / 3) * 4 + EVENT_ENVELOPE_BYTES, maxBytes);
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (handleLines(lines.push(done ? undefined : value), audio)) {
        // Whatever follows `[DONE]` is not read; closing the stream releases the connection.
        await reader.cancel();
        return audio.finish();
      }
      if (done) break;
    }
  } catch (err) {
    await reader.cancel();
    throw err;
  }
  throw new MediaGenerationFailure("music", "invalid_response", {
    reason: "stream_ended_before_done",
  });
}
