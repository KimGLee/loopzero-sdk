/**
 * Deepgram pre-recorded speech-to-text (OC-103): `POST <baseUrl>/listen` with the clip as the raw
 * body under its own `content-type`, `Authorization: Token <key>`, and the options as query
 * parameters (https://developers.deepgram.com/docs/pre-recorded-audio, read 2026-12-03).
 *
 * The answer's `results.channels[]` each hold `alternatives[]`, best first. The transcript is the
 * first alternative of every channel, joined in provider order with a blank line: with
 * `multichannel` the channels are separate speakers or tracks, not competing hypotheses (OpenClaw
 * joins them the same way, `extensions/deepgram/audio.ts:11-40`). A channel with no alternatives
 * is silence, as in Deepgram's language-detection example; a channel without an `alternatives`
 * list, or a transcript that is not a string, is `invalid_response`.
 *
 * Retry policy, the same as every backend of this module and as OpenClaw's Deepgram POST: one
 * request per call, no automatic retry. A transcription is billed per request, and Deepgram's
 * advice for `429` is backoff by the caller (https://developers.deepgram.com/docs/errors). The
 * failure's `code` tells the caller which failures are worth retrying (`rate_limited`,
 * `upstream_error`, `timeout`, `fetch_failed`).
 */

import {
  bareMediaType,
  callSignal,
  postVoiceRequest,
  readBoundedJson,
  resolveEndpoint,
  transportFailure,
  type VoiceFetch,
  VoiceProviderFailure,
} from "./internal/audio-api.js";
import {
  applyExtraQuery,
  DEEPGRAM_BASE_URL,
  type DeepgramOptions,
  deepgramQuery,
  resolveDeepgramKey,
} from "./internal/deepgram.js";
import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import {
  type AudioClip,
  checkClip,
  DEFAULT_MAX_TRANSCRIPTION_AUDIO_BYTES,
  type Transcription,
  type TranscriptionCallOptions,
} from "./transcription.js";

/** Options for {@link createDeepgramTranscriber}. */
export interface DeepgramTranscriberOptions extends DeepgramOptions {
  /** Largest clip sent. Omitted ⇒ {@link DEFAULT_MAX_TRANSCRIPTION_AUDIO_BYTES}. */
  maxAudioBytes?: number;
  /** Deadline of one call, upload and answer together. Omitted ⇒ 60 000 ms. */
  timeoutMs?: number;
  /** Injectable `fetch` (default `globalThis.fetch`), for offline tests. */
  fetchImpl?: VoiceFetch;
}

/** A Deepgram transcript, with what Deepgram reports beside the words. */
export interface DeepgramTranscription extends Transcription {
  /** Deepgram's `request_id`, the id its support asks for. */
  readonly requestId?: string;
  /** Length of the audio in seconds, as Deepgram measured it. */
  readonly durationSeconds?: number;
  /** Confidence of the transcript, 0 to 1; only for a single-channel answer. */
  readonly confidence?: number;
  /** BCP-47 tag of the language Deepgram detected (with `detect_language`). */
  readonly detectedLanguage?: string;
}

/** A transcriber that answers a {@link DeepgramTranscription}. */
export type DeepgramTranscriber = (
  clip: AudioClip,
  options?: TranscriptionCallOptions,
) => Promise<DeepgramTranscription>;

/** Ceiling on the JSON answer read back: word timings make it larger than the transcript. */
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

function malformed(reason: string): VoiceProviderFailure {
  return new VoiceProviderFailure("transcription", "invalid_response", { reason });
}

/** The channels of an answer, or the failure naming what is wrong with it. */
function channelsOf(answer: unknown): JsonRecord[] {
  const channels = asRecord(asRecord(answer)?.results)?.channels;
  if (!Array.isArray(channels)) throw malformed("no_results_channels");
  return channels.map((channel) => {
    const record = asRecord(channel);
    if (record === undefined || !Array.isArray(record.alternatives)) {
      throw malformed("channel_without_alternatives");
    }
    return record;
  });
}

/** The best alternative's transcript of one channel; a channel with no alternatives is silence. */
function bestAlternative(channel: JsonRecord): { transcript: string; confidence?: number } {
  const alternatives = channel.alternatives as unknown[];
  if (alternatives.length === 0) return { transcript: "" };
  const best = asRecord(alternatives[0]);
  if (typeof best?.transcript !== "string") throw malformed("transcript_not_a_string");
  return typeof best.confidence === "number"
    ? { transcript: best.transcript.trim(), confidence: best.confidence }
    : { transcript: best.transcript.trim() };
}

function transcriptionOf(answer: unknown): DeepgramTranscription {
  const channels = channelsOf(answer);
  const best = channels.map(bestAlternative);
  const text = best
    .map((alternative) => alternative.transcript)
    .filter((transcript) => transcript !== "")
    .join("\n\n");
  if (text === "") throw new VoiceProviderFailure("transcription", "empty_transcript");
  const metadata = asRecord(asRecord(answer)?.metadata);
  const confidence = best.length === 1 ? best[0]?.confidence : undefined;
  const language = channels[0]?.detected_language;
  return {
    text,
    ...(typeof metadata?.request_id === "string" ? { requestId: metadata.request_id } : {}),
    ...(typeof metadata?.duration === "number" ? { durationSeconds: metadata.duration } : {}),
    ...(confidence === undefined ? {} : { confidence }),
    ...(typeof language === "string" ? { detectedLanguage: language } : {}),
  };
}

/**
 * Build a transcriber over Deepgram's pre-recorded `/listen` endpoint.
 *
 * Throws at build time when neither `apiKey` nor `DEEPGRAM_API_KEY` is set, on a base URL that is
 * not http(s), an empty model or language, or a limit that is not a positive integer. Calls reject
 * with a {@link VoiceProviderFailure} (`operation: "transcription"`); a Deepgram error body gives
 * its `err_code` or `category` as `provider_code` and its `err_msg` or `message` as
 * `provider_message`, with the key redacted.
 */
export function createDeepgramTranscriber(
  opts: DeepgramTranscriberOptions = {},
): DeepgramTranscriber {
  const factory = "createDeepgramTranscriber";
  const apiKey = resolveDeepgramKey(factory, opts);
  const endpoint = {
    ...resolveEndpoint(factory, {
      apiKey,
      baseUrl: opts.baseUrl ?? DEEPGRAM_BASE_URL,
      ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
      ...(opts.fetchImpl === undefined ? {} : { fetchImpl: opts.fetchImpl }),
    }),
    keyHeader: { name: "authorization", value: `Token ${apiKey}` },
  };
  const query = deepgramQuery(factory, opts);
  applyExtraQuery(query, opts);
  const path = `/listen?${query.toString()}`;
  const maxAudioBytes = requirePositiveInteger(
    factory,
    "maxAudioBytes",
    opts.maxAudioBytes ?? DEFAULT_MAX_TRANSCRIPTION_AUDIO_BYTES,
  );

  return async (clip, options = {}) => {
    checkClip(clip, maxAudioBytes);
    const signal = callSignal(endpoint.timeoutMs, options.signal);
    let answer: unknown;
    try {
      const response = await postVoiceRequest(
        "transcription",
        endpoint,
        path,
        { bytes: clip.data, contentType: bareMediaType(clip.mediaType) },
        "application/json",
        signal,
      );
      answer = await readBoundedJson("transcription", response, MAX_ANSWER_BYTES);
    } catch (err) {
      throw transportFailure("transcription", err, signal, endpoint.timeoutMs);
    }
    return transcriptionOf(answer);
  };
}
