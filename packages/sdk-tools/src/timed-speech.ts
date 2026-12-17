/**
 * Speech with the time of each word, for captions and cuts that follow the voice.
 *
 * Only ElevenLabs implements it here: `POST /v1/text-to-speech/{voice_id}/with-timestamps`
 * (https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps, read
 * 2026-12-17) answers JSON with the audio in base64 and an alignment per character, which
 * {@link wordsFromCharacterAlignment} turns into words. A word's fields follow `RealtimeWord`, the
 * timing of the transcription side.
 */

import { Buffer } from "node:buffer";

import { postVoiceRequest, readBoundedJson, VoiceProviderFailure } from "./internal/audio-api.js";
import { type SpeechCallOptions, speechSynthesizer } from "./internal/speech-request.js";
import { type ElevenLabsSpeechOptions, resolveElevenLabsSpeech } from "./speech-providers.js";
import type { SynthesizedAudio } from "./text-to-speech.js";

/** A spoken word and when it is said, in seconds from the start of the speech. */
export interface SpokenWord {
  readonly word: string;
  readonly startSeconds: number;
  readonly endSeconds: number;
}

/** A speech with the time of each word. */
export interface TimedSpeech extends SynthesizedAudio {
  readonly words: readonly SpokenWord[];
  /** End of the last aligned character; 0 when nothing was aligned. */
  readonly durationSeconds: number;
}

/** A synthesizer that also says when each word is spoken. */
export type TimedSpeechSynthesizer = (
  text: string,
  options?: SpeechCallOptions,
) => Promise<TimedSpeech>;

/** ElevenLabs' alignment of a speech, one entry per character, in its own field names. */
export interface CharacterAlignment {
  readonly characters: readonly string[];
  readonly character_start_times_seconds: readonly number[];
  readonly character_end_times_seconds: readonly number[];
}

/**
 * The words of a character alignment: each runs from the start of its first character to the end
 * of its last, and whitespace only separates words. Throws a `RangeError` when the three lists do
 * not have the same length.
 */
export function wordsFromCharacterAlignment(alignment: CharacterAlignment): SpokenWord[] {
  const {
    characters,
    character_start_times_seconds: starts,
    character_end_times_seconds: ends,
  } = alignment;
  if (starts.length !== characters.length || ends.length !== characters.length) {
    throw new RangeError(
      `wordsFromCharacterAlignment: ${characters.length} characters, ${starts.length} start times and ${ends.length} end times`,
    );
  }
  const words: { word: string; startSeconds: number; endSeconds: number }[] = [];
  let current: (typeof words)[number] | undefined;
  characters.forEach((character, i) => {
    if (/^\s*$/.test(character)) {
      current = undefined;
      return;
    }
    const endSeconds = ends[i] as number;
    if (current === undefined) {
      current = { word: character, startSeconds: starts[i] as number, endSeconds };
      words.push(current);
    } else {
      current.word += character;
      current.endSeconds = endSeconds;
    }
  });
  return words;
}

/** Room the JSON around the base64 audio may take: the two alignments of a long text. */
const ALIGNMENT_ENVELOPE_BYTES = 4 * 1024 * 1024;

const isNumberList = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((item) => typeof item === "number" && Number.isFinite(item));

/** The answer's alignment, checked; `no_alignment` or `malformed_alignment` otherwise. */
function alignmentOf(answer: { alignment?: unknown }): CharacterAlignment {
  const alignment = answer.alignment as Partial<Record<keyof CharacterAlignment, unknown>> | null;
  if (alignment === null || typeof alignment !== "object") {
    throw new VoiceProviderFailure("speech", "invalid_response", { reason: "no_alignment" });
  }
  const { characters, character_start_times_seconds, character_end_times_seconds } = alignment;
  const wellFormed =
    Array.isArray(characters) &&
    characters.every((item) => typeof item === "string") &&
    isNumberList(character_start_times_seconds) &&
    isNumberList(character_end_times_seconds) &&
    character_start_times_seconds.length === characters.length &&
    character_end_times_seconds.length === characters.length;
  if (!wellFormed) {
    throw new VoiceProviderFailure("speech", "invalid_response", { reason: "malformed_alignment" });
  }
  return { characters, character_start_times_seconds, character_end_times_seconds };
}

/** The decoded audio of the answer, within `maxAudioBytes`. */
function audioOf(answer: { audio_base64?: unknown }, maxAudioBytes: number): Uint8Array {
  const encoded = answer.audio_base64;
  if (typeof encoded !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new VoiceProviderFailure("speech", "invalid_response", { reason: "audio_not_base64" });
  }
  const audio = new Uint8Array(Buffer.from(encoded, "base64"));
  if (audio.length === 0) throw new VoiceProviderFailure("speech", "empty_audio");
  if (audio.length > maxAudioBytes) {
    throw new VoiceProviderFailure("speech", "too_large", {
      bytes: audio.length,
      max_bytes: maxAudioBytes,
    });
  }
  return audio;
}

/**
 * Speech from ElevenLabs with the time of each word. Takes the options of
 * `createElevenLabsSpeechSynthesizer` and fails the same way; an answer without an alignment is
 * `invalid_response` with `reason: "no_alignment"`.
 */
export function createElevenLabsTimedSpeechSynthesizer(
  opts: ElevenLabsSpeechOptions,
): TimedSpeechSynthesizer {
  const request = resolveElevenLabsSpeech("createElevenLabsTimedSpeechSynthesizer", opts);
  const { endpoint, maxAudioBytes } = request.provider;
  // Base64 takes four bytes for every three, and the alignment comes next to it.
  const maxAnswerBytes = Math.ceil(maxAudioBytes / 3) * 4 + ALIGNMENT_ENVELOPE_BYTES;
  return speechSynthesizer(endpoint, async (text, signal): Promise<TimedSpeech> => {
    const response = await postVoiceRequest(
      "speech",
      endpoint,
      `${request.voicePath}/with-timestamps${request.query}`,
      { json: request.body(text) },
      "application/json",
      signal,
    );
    const answer = await readBoundedJson("speech", response, maxAnswerBytes);
    if (typeof answer !== "object" || answer === null) {
      throw new VoiceProviderFailure("speech", "invalid_response", {
        reason: "body_is_not_an_object",
      });
    }
    const audio = audioOf(answer, maxAudioBytes);
    const alignment = alignmentOf(answer);
    const ends = alignment.character_end_times_seconds;
    return {
      audio,
      mimeType: request.mediaType,
      words: wordsFromCharacterAlignment(alignment),
      durationSeconds: ends.length === 0 ? 0 : (ends[ends.length - 1] as number),
    };
  });
}
