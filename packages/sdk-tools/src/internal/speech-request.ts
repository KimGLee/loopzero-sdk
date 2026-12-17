/** One speech synthesis call, as every provider of `loopzero-sdk-tools/voice` makes it. */

import type { SynthesizedAudio, TextToSpeechCallback } from "../text-to-speech.js";
import {
  bareMediaType,
  callSignal,
  postVoiceRequest,
  type ResolvedEndpoint,
  readBoundedBytes,
  transportFailure,
  VoiceProviderFailure,
  type VoiceRequestBody,
} from "./audio-api.js";

/** Default ceiling on the audio read back: 10 MiB, the `text_to_speech` tool's own default. */
export const DEFAULT_MAX_SPEECH_BYTES = 10 * 1024 * 1024;

/** Options of one synthesis call. */
export interface SpeechCallOptions {
  /** Cancels the call; the rejection is `aborted`. */
  signal?: AbortSignal;
}

/** A synthesizer: a {@link TextToSpeechCallback} that also takes a per-call signal. */
export type SpeechSynthesizer = TextToSpeechCallback &
  ((text: string, options?: SpeechCallOptions) => Promise<SynthesizedAudio>);

/** A synthesizer over `speak`: refuses empty text, and gives each call its deadline. */
export function speechSynthesizer<Audio extends SynthesizedAudio>(
  endpoint: ResolvedEndpoint,
  speak: (text: string, signal: AbortSignal) => Promise<Audio>,
): (text: string, options?: SpeechCallOptions) => Promise<Audio> {
  return async (text: string, options: SpeechCallOptions = {}): Promise<Audio> => {
    if (typeof text !== "string" || text.trim() === "") {
      throw new VoiceProviderFailure("speech", "invalid_request", { reason: "empty_text" });
    }
    const signal = callSignal(endpoint.timeoutMs, options.signal);
    try {
      return await speak(text, signal);
    } catch (err) {
      throw transportFailure("speech", err, signal, endpoint.timeoutMs);
    }
  };
}

/** A request whose answer is the audio itself. */
export interface SpeechRequest {
  readonly endpoint: ResolvedEndpoint;
  readonly path: string;
  readonly body: VoiceRequestBody;
  readonly maxAudioBytes: number;
  readonly signal: AbortSignal;
  /** The media type of the asked format, for an answer that names none. */
  readonly mediaType: string;
}

/** The request, the content-type check and the bounded read. */
export async function postSpeech(request: SpeechRequest): Promise<SynthesizedAudio> {
  const { endpoint, path, body, maxAudioBytes, signal, mediaType } = request;
  const response = await postVoiceRequest("speech", endpoint, path, body, "audio/*", signal);
  const contentType = bareMediaType(response.headers.get("content-type") ?? "");
  if (contentType === "application/json" || contentType.startsWith("text/")) {
    await response.body?.cancel();
    throw new VoiceProviderFailure("speech", "invalid_response", {
      reason: "body_is_not_audio",
      content_type: contentType,
    });
  }
  const audio = await readBoundedBytes("speech", response, maxAudioBytes);
  if (audio.length === 0) throw new VoiceProviderFailure("speech", "empty_audio");
  return { audio, mimeType: speechMediaType(contentType, mediaType) };
}

/**
 * The media type of the clip: the provider's own `audio/*` label when it sent one, else the one
 * the asked format implies (`application/octet-stream` or no header at all says nothing).
 * `audio/mp3` and `audio/x-wav` are normalised so `text_to_speech` finds them in its table.
 */
function speechMediaType(contentType: string, implied: string): string {
  if (contentType === "audio/mp3") return "audio/mpeg";
  if (contentType === "audio/wave" || contentType === "audio/x-wav") return "audio/wav";
  return contentType.startsWith("audio/") ? contentType : implied;
}
