/**
 * Speech providers with an API of their own: ElevenLabs, Azure AI Speech and Google Cloud
 * Text-to-Speech. Each factory returns the same {@link SpeechSynthesizer} as
 * `createOpenAiCompatibleSpeechSynthesizer`, with the same failures, so any of them plugs into
 * `createTextToSpeechTool({ synthesize })`.
 */

import {
  postVoiceRequest,
  readBoundedJson,
  requireNonEmpty,
  resolveEndpoint,
  type VoiceFetch,
  VoiceProviderFailure,
} from "./internal/audio-api.js";
import { requirePositiveInteger } from "./internal/fixed-origin-client.js";
import {
  DEFAULT_MAX_SPEECH_BYTES,
  postSpeech,
  type SpeechSynthesizer,
  speechSynthesizer,
} from "./internal/speech-request.js";

/** What the three providers' options share. */
export interface SpeechProviderOptions {
  /** The provider's API key. Required, never read from the environment. */
  apiKey: string;
  /** API root, for a regional or private endpoint. Omitted ⇒ the provider's public one. */
  baseUrl?: string;
  /** Deadline of one call, headers and body together. Omitted ⇒ 60 000 ms. */
  timeoutMs?: number;
  /** Largest clip read back. Omitted ⇒ 10 MiB. */
  maxAudioBytes?: number;
  /** Injectable `fetch` (default `globalThis.fetch`), for offline tests. */
  fetchImpl?: VoiceFetch;
}

function resolveProvider(
  factory: string,
  opts: SpeechProviderOptions,
  publicUrl: string,
  keyHeader: string,
) {
  const { timeoutMs, fetchImpl } = opts;
  const endpoint = resolveEndpoint(factory, {
    apiKey: opts.apiKey,
    baseUrl: opts.baseUrl ?? publicUrl,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
  });
  return {
    endpoint: { ...endpoint, keyHeader: { name: keyHeader, value: endpoint.apiKey } },
    maxAudioBytes: requirePositiveInteger(
      factory,
      "maxAudioBytes",
      opts.maxAudioBytes ?? DEFAULT_MAX_SPEECH_BYTES,
    ),
  };
}

/** ElevenLabs' `voice_settings`, in its own field names. */
export interface ElevenLabsVoiceSettings {
  stability?: number;
  similarity_boost?: number;
  style?: number;
  speed?: number;
  use_speaker_boost?: boolean;
}

/** Options for {@link createElevenLabsSpeechSynthesizer}. */
export interface ElevenLabsSpeechOptions extends SpeechProviderOptions {
  /** Voice id, from the ElevenLabs voice library. */
  voiceId: string;
  /** Omitted ⇒ the API's default, `eleven_multilingual_v2`. */
  modelId?: string;
  /** `output_format`, such as `mp3_44100_128` (the default) or `wav_24000`. Not headerless audio. */
  outputFormat?: `mp3_${string}` | `wav_${string}` | `opus_${string}`;
  voiceSettings?: ElevenLabsVoiceSettings;
}

/** What both ElevenLabs synthesizers resolve at build time: endpoint, voice path, format, body. */
export interface ElevenLabsSpeechRequest {
  readonly provider: ReturnType<typeof resolveProvider>;
  /** `/text-to-speech/{voice_id}`, encoded. */
  readonly voicePath: string;
  /** `?output_format=...`, encoded. */
  readonly query: string;
  /** The media type the asked format implies. */
  readonly mediaType: string;
  readonly body: (text: string) => Record<string, unknown>;
}

/** Validate the ElevenLabs options once; a bad value throws at build time, not on first use. */
export function resolveElevenLabsSpeech(
  factory: string,
  opts: ElevenLabsSpeechOptions,
): ElevenLabsSpeechRequest {
  const provider = resolveProvider(factory, opts, "https://api.elevenlabs.io/v1", "xi-api-key");
  const voiceId = requireNonEmpty(factory, "voiceId", opts.voiceId);
  const format = opts.outputFormat ?? "mp3_44100_128";
  const mediaType = { mp3: "audio/mpeg", wav: "audio/wav", opus: "audio/opus" }[
    format.split("_")[0] as string
  ];
  if (mediaType === undefined) {
    throw new TypeError(`${factory}: outputFormat ${format} is not supported`);
  }
  return {
    provider,
    voicePath: `/text-to-speech/${encodeURIComponent(voiceId)}`,
    query: `?output_format=${encodeURIComponent(format)}`,
    mediaType,
    body: (text) => ({
      text,
      ...(opts.modelId === undefined ? {} : { model_id: opts.modelId }),
      ...(opts.voiceSettings === undefined ? {} : { voice_settings: opts.voiceSettings }),
    }),
  };
}

/**
 * Speech from ElevenLabs: `POST /v1/text-to-speech/{voice_id}`
 * (https://elevenlabs.io/docs/api-reference/text-to-speech/convert, read 2026-12-15).
 */
export function createElevenLabsSpeechSynthesizer(
  opts: ElevenLabsSpeechOptions,
): SpeechSynthesizer {
  const request = resolveElevenLabsSpeech("createElevenLabsSpeechSynthesizer", opts);
  const { provider, mediaType } = request;
  return speechSynthesizer(provider.endpoint, (text, signal) =>
    postSpeech({
      ...provider,
      path: `${request.voicePath}${request.query}`,
      mediaType,
      signal,
      body: { json: request.body(text) },
    }),
  );
}

/** Options for {@link createAzureSpeechSynthesizer}. */
export interface AzureSpeechOptions extends SpeechProviderOptions {
  /** Region of the Speech resource, such as `eastus`. Not needed with `baseUrl`. */
  region?: string;
  /** Voice name, such as `pt-BR-FranciscaNeural`. */
  voice: string;
  /** Language of the text. Omitted ⇒ the first two parts of the voice's name (`pt-BR`). */
  language?: string;
  /** `X-Microsoft-OutputFormat`, MP3 or WAV. Omitted ⇒ `audio-24khz-96kbitrate-mono-mp3`. */
  outputFormat?: `audio-${string}-mp3` | `riff-${string}`;
}

const XML_ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "'": "&apos;",
  '"': "&quot;",
};

/** Text as XML character data; the control characters XML 1.0 has no way to write are dropped. */
function escapeXml(value: string): string {
  return value
    .replace(/\p{Cc}|[\uFFFE\uFFFF]/gu, (character) =>
      "\t\n\r".includes(character) ? character : "",
    )
    .replace(/[&<>'"]/g, (character) => XML_ENTITIES[character] as string);
}

/**
 * Speech from Azure AI Speech: SSML to `POST /cognitiveservices/v1`
 * (https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech, read
 * 2026-12-15). The text is sent as plain text: SSML in it is read aloud, not applied. Azure cuts an
 * answer at 10 minutes of audio without an error.
 */
export function createAzureSpeechSynthesizer(opts: AzureSpeechOptions): SpeechSynthesizer {
  const factory = "createAzureSpeechSynthesizer";
  if (opts.baseUrl === undefined && !/^[a-z0-9]+$/.test(opts.region ?? "")) {
    throw new TypeError(`${factory}: region must be an Azure region such as eastus`);
  }
  const publicUrl = `https://${opts.region}.tts.speech.microsoft.com`;
  const provider = resolveProvider(factory, opts, publicUrl, "ocp-apim-subscription-key");
  const voice = requireNonEmpty(factory, "voice", opts.voice);
  const language = opts.language ?? voice.split("-").slice(0, 2).join("-");
  const format = opts.outputFormat ?? "audio-24khz-96kbitrate-mono-mp3";
  const open = `<speak version='1.0' xml:lang='${escapeXml(language)}'><voice name='${escapeXml(voice)}'>`;
  return speechSynthesizer(provider.endpoint, (text, signal) =>
    postSpeech({
      ...provider,
      path: "/cognitiveservices/v1",
      mediaType: format.startsWith("riff-") ? "audio/wav" : "audio/mpeg",
      signal,
      body: {
        bytes: new TextEncoder().encode(`${open}${escapeXml(text)}</voice></speak>`),
        contentType: "application/ssml+xml",
        headers: { "x-microsoft-outputformat": format },
      },
    }),
  );
}

/** Options for {@link createGoogleSpeechSynthesizer}. */
export interface GoogleSpeechOptions extends SpeechProviderOptions {
  /** BCP-47 language of the voice, such as `pt-BR`. */
  languageCode: string;
  /** Voice name, such as `pt-BR-Neural2-A`. Omitted ⇒ Google picks one for the language. */
  voice?: string;
  /** `MP3` (default), `LINEAR16`, which is WAV, or `OGG_OPUS`. */
  audioEncoding?: "MP3" | "LINEAR16" | "OGG_OPUS";
  /** `speakingRate`, 0.25 to 2. Omitted ⇒ 1. */
  speakingRate?: number;
}

const GOOGLE_MEDIA_TYPES = {
  MP3: "audio/mpeg",
  LINEAR16: "audio/wav",
  OGG_OPUS: "audio/ogg",
} as const;
/** The most text one `text:synthesize` call takes, in bytes. */
const GOOGLE_MAX_TEXT_BYTES = 5000;

/** The clip in a `text:synthesize` answer, decoded and checked. */
function googleAudio(answer: unknown, maxAudioBytes: number): Uint8Array {
  const content = (answer as { audioContent?: unknown } | null)?.audioContent;
  if (typeof content !== "string") {
    throw new VoiceProviderFailure("speech", "invalid_response", { reason: "no_audio_content" });
  }
  const audio = new Uint8Array(Buffer.from(content, "base64"));
  if (audio.length === 0) throw new VoiceProviderFailure("speech", "empty_audio");
  if (audio.length > maxAudioBytes) {
    const detail = { bytes: audio.length, max_bytes: maxAudioBytes };
    throw new VoiceProviderFailure("speech", "too_large", detail);
  }
  return audio;
}

/**
 * Speech from Google Cloud Text-to-Speech with an API key: `POST /v1/text:synthesize`
 * (https://cloud.google.com/text-to-speech/docs/reference/rest/v1/text/synthesize, read
 * 2026-12-15). A text over the API's 5000 bytes is refused as `too_large` before any request.
 */
export function createGoogleSpeechSynthesizer(opts: GoogleSpeechOptions): SpeechSynthesizer {
  const factory = "createGoogleSpeechSynthesizer";
  const { endpoint, maxAudioBytes } = resolveProvider(
    factory,
    opts,
    "https://texttospeech.googleapis.com/v1",
    "x-goog-api-key",
  );
  const languageCode = requireNonEmpty(factory, "languageCode", opts.languageCode);
  const audioEncoding = opts.audioEncoding ?? "MP3";
  return speechSynthesizer(endpoint, async (text, signal) => {
    const bytes = Buffer.byteLength(text);
    if (bytes > GOOGLE_MAX_TEXT_BYTES) {
      const detail = { reason: "text", bytes, max_bytes: GOOGLE_MAX_TEXT_BYTES };
      throw new VoiceProviderFailure("speech", "too_large", detail);
    }
    const body = {
      input: { text },
      voice: { languageCode, ...(opts.voice === undefined ? {} : { name: opts.voice }) },
      audioConfig: {
        audioEncoding,
        ...(opts.speakingRate === undefined ? {} : { speakingRate: opts.speakingRate }),
      },
    };
    const response = await postVoiceRequest(
      "speech",
      endpoint,
      "/text:synthesize",
      { json: body },
      "application/json",
      signal,
    );
    // Base64 takes 4 characters for 3 bytes; the rest is room for the JSON around it.
    const limit = Math.ceil(maxAudioBytes / 3) * 4 + 1024;
    const audio = googleAudio(await readBoundedJson("speech", response, limit), maxAudioBytes);
    return { audio, mimeType: GOOGLE_MEDIA_TYPES[audioEncoding] };
  });
}
