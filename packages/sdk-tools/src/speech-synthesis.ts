/**
 * A speech provider for `text_to_speech` (OC-102): any OpenAI-compatible `POST /audio/speech`.
 *
 * The same request shape is served by OpenAI (`https://api.openai.com/v1`) and by OpenRouter
 * (`https://openrouter.ai/api/v1`), which routes it to many speech models (Kokoro, Voxtral,
 * Gemini TTS, ElevenLabs, Fish Audio, Deepgram Aura and others) with one key. OpenRouter documents
 * the endpoint as "compatible with the OpenAI Audio Speech API", with `model`, `input`, `voice`,
 * `response_format` (`mp3`, `pcm` or `wav`) and `speed`, and answers the raw audio bytes with
 * `Content-Type: audio/mpeg` for mp3 (https://openrouter.ai/docs/guides/overview/multimodal/tts,
 * read 2026-12-01). Which voices and formats a model takes varies; OpenRouter lists them at
 * `GET /api/v1/audio/speech/models`.
 *
 * The returned function is a {@link TextToSpeechCallback}, so it plugs straight into
 * `createTextToSpeechTool({ synthesize })`, and an app can also call it directly to answer a voice
 * note with speech. A failure rejects with a {@link VoiceProviderFailure} (`operation: "speech"`).
 */

import {
  requireNonEmpty,
  resolveEndpoint,
  type VoiceEndpointOptions,
} from "./internal/audio-api.js";
import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import {
  DEFAULT_MAX_SPEECH_BYTES,
  postSpeech,
  type SpeechSynthesizer,
  speechSynthesizer,
} from "./internal/speech-request.js";

/** The encodings this backend asks for: every one `text_to_speech` can save under an extension. */
export type SpeechResponseFormat = "mp3" | "wav" | "opus" | "aac" | "flac";

/** The media type each format is labelled with when the provider sends no usable `Content-Type`. */
const FORMAT_MEDIA_TYPES: Readonly<Record<SpeechResponseFormat, string>> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  opus: "audio/opus",
  aac: "audio/aac",
  flac: "audio/flac",
};

/** Options for {@link createOpenAiCompatibleSpeechSynthesizer}. */
export interface OpenAiCompatibleSpeechOptions extends VoiceEndpointOptions {
  /** Speech model, such as `gpt-4o-mini-tts` on OpenAI or `hexgrad/kokoro-82m` on OpenRouter. */
  model: string;
  /** Voice id the model knows, such as `alloy` or `af_alloy`. */
  voice: string;
  /** Encoding asked for. Omitted ⇒ `mp3`, the one every listed provider serves. */
  responseFormat?: SpeechResponseFormat;
  /** Playback speed multiplier; sent only when set, since some models refuse a non-default one. */
  speed?: number;
  /** Delivery instructions (tone, pace), for the models that take them. Sent only when set. */
  instructions?: string;
  /** Largest clip read back. Omitted ⇒ {@link DEFAULT_MAX_SPEECH_BYTES}. */
  maxAudioBytes?: number;
}

/** The body this backend posts, as OpenAI and OpenRouter document it. */
export interface SpeechRequestBody {
  model: string;
  input: string;
  voice: string;
  response_format: SpeechResponseFormat;
  speed?: number;
  instructions?: string;
}

/**
 * Build a speech synthesizer over an OpenAI-compatible `/audio/speech` endpoint.
 *
 * Throws at build time on a missing key, model or voice, a base URL that is not http(s), or a
 * limit that is not a positive integer. Each call rejects with a {@link VoiceProviderFailure} on
 * an HTTP error (`unauthorized`, `payment_required`, `rate_limited`, `invalid_request`, ...), a
 * redirect, the deadline, a body over `maxAudioBytes`, a body that is JSON instead of audio
 * (`invalid_response`) or an empty one (`empty_audio`).
 */
export function createOpenAiCompatibleSpeechSynthesizer(
  opts: OpenAiCompatibleSpeechOptions,
): SpeechSynthesizer {
  const factory = "createOpenAiCompatibleSpeechSynthesizer";
  const endpoint = resolveEndpoint(factory, opts);
  const model = requireNonEmpty(factory, "model", opts.model);
  const voice = requireNonEmpty(factory, "voice", opts.voice);
  const responseFormat = opts.responseFormat ?? "mp3";
  if (!(responseFormat in FORMAT_MEDIA_TYPES)) {
    throw new TypeError(`${factory}: responseFormat ${String(responseFormat)} is not supported`);
  }
  const maxAudioBytes = requirePositiveInteger(
    factory,
    "maxAudioBytes",
    opts.maxAudioBytes ?? DEFAULT_MAX_SPEECH_BYTES,
  );

  return speechSynthesizer(endpoint, async (text, signal) => {
    const body: SpeechRequestBody = {
      model,
      input: text,
      voice,
      response_format: responseFormat,
      ...(opts.speed === undefined ? {} : { speed: opts.speed }),
      ...(opts.instructions === undefined ? {} : { instructions: opts.instructions }),
    };
    return postSpeech({
      endpoint,
      path: "/audio/speech",
      body: { json: body },
      maxAudioBytes,
      signal,
      mediaType: FORMAT_MEDIA_TYPES[responseFormat],
    });
  });
}
