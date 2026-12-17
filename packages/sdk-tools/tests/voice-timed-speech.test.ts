/**
 * ElevenLabs speech with the time of each word, against a fake `fetch`.
 *
 * The answers follow the response schema of `POST /v1/text-to-speech/{voice_id}/with-timestamps`
 * (https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps, read
 * 2026-12-17): `audio_base64`, and `alignment` and `normalized_alignment`, both nullable, each with
 * `characters`, `character_start_times_seconds` and `character_end_times_seconds`. They are built
 * from that schema, not captured from a live call.
 */

import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import {
  createElevenLabsTimedSpeechSynthesizer,
  type VoiceFetch,
  VoiceProviderFailure,
  wordsFromCharacterAlignment,
} from "../src/voice.js";

const KEY = "timed-speech-secret-0123456789";
const AUDIO = Uint8Array.from([0xff, 0xfb, 0x90, 0x44, 0x00, 0x01]);

/** An alignment of `text` where character `i` runs from `i / 10` to `(i + 1) / 10` seconds. */
function alignmentOf(text: string) {
  const characters = [...text];
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => i / 10),
    character_end_times_seconds: characters.map((_, i) => (i + 1) / 10),
  };
}

function fake(answer: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl: VoiceFetch = async (url, init) => {
    calls.push({ url, init });
    return answer();
  };
  return { fetchImpl, calls };
}

const timedAnswer = (text: string, audio: Uint8Array = AUDIO) =>
  Response.json({
    audio_base64: Buffer.from(audio).toString("base64"),
    alignment: alignmentOf(text),
    normalized_alignment: alignmentOf(text),
  });

async function failureOf(call: Promise<unknown>): Promise<VoiceProviderFailure> {
  const error = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof VoiceProviderFailure)) throw new Error(`no failure: ${String(error)}`);
  return error;
}

describe("createElevenLabsTimedSpeechSynthesizer", () => {
  it("asks for timestamps with the key in its header and returns the audio and each word", async () => {
    const { fetchImpl, calls } = fake(() => timedAnswer("Olá mundo"));
    const speak = createElevenLabsTimedSpeechSynthesizer({
      apiKey: KEY,
      voiceId: "JBFqnCBsd6RMkjVDRZzb",
      modelId: "eleven_multilingual_v2",
      fetchImpl,
    });

    const said = await speak("Olá mundo");

    expect(calls[0]?.url).toBe(
      "https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb/with-timestamps?output_format=mp3_44100_128",
    );
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["xi-api-key"]).toBe(KEY);
    expect(headers.authorization).toBeUndefined();
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      text: "Olá mundo",
      model_id: "eleven_multilingual_v2",
    });
    expect(said.audio).toEqual(AUDIO);
    expect(said.mimeType).toBe("audio/mpeg");
    expect(said.words).toEqual([
      { word: "Olá", startSeconds: 0, endSeconds: 0.3 },
      { word: "mundo", startSeconds: 0.4, endSeconds: 0.9 },
    ]);
    expect(said.durationSeconds).toBe(0.9);
  });

  it("rejects an answer without an alignment as invalid_response", async () => {
    const { fetchImpl } = fake(() =>
      Response.json({ audio_base64: Buffer.from(AUDIO).toString("base64"), alignment: null }),
    );
    const error = await failureOf(
      createElevenLabsTimedSpeechSynthesizer({ apiKey: KEY, voiceId: "v", fetchImpl })("Go"),
    );

    expect(error.operation).toBe("speech");
    expect(error.code).toBe("invalid_response");
    expect(error.detail.reason).toBe("no_alignment");
  });

  it("rejects an alignment whose lists do not line up", async () => {
    const alignment = alignmentOf("Go");
    alignment.character_end_times_seconds.pop();
    const { fetchImpl } = fake(() =>
      Response.json({ audio_base64: Buffer.from(AUDIO).toString("base64"), alignment }),
    );
    const error = await failureOf(
      createElevenLabsTimedSpeechSynthesizer({ apiKey: KEY, voiceId: "v", fetchImpl })("Go"),
    );

    expect(error.code).toBe("invalid_response");
    expect(error.detail.reason).toBe("malformed_alignment");
  });

  it("refuses audio larger than maxAudioBytes", async () => {
    const { fetchImpl } = fake(() => timedAnswer("Go", new Uint8Array(64).fill(1)));
    const error = await failureOf(
      createElevenLabsTimedSpeechSynthesizer({
        apiKey: KEY,
        voiceId: "v",
        maxAudioBytes: 32,
        fetchImpl,
      })("Go"),
    );

    expect(error.code).toBe("too_large");
    expect(error.detail.max_bytes).toBe(32);
  });

  it("fails with the status of a refused key and never repeats the key", async () => {
    const { fetchImpl } = fake(() =>
      Response.json({ detail: { message: `invalid key ${KEY}` } }, { status: 401 }),
    );
    const error = await failureOf(
      createElevenLabsTimedSpeechSynthesizer({ apiKey: KEY, voiceId: "v", fetchImpl })("Go"),
    );

    expect(error.code).toBe("unauthorized");
    expect(error.message).not.toContain(KEY);
  });
});

describe("wordsFromCharacterAlignment", () => {
  it("runs each word from its first letter to its last, without the spaces", () => {
    expect(wordsFromCharacterAlignment(alignmentOf("Hi there."))).toEqual([
      { word: "Hi", startSeconds: 0, endSeconds: 0.2 },
      { word: "there.", startSeconds: 0.3, endSeconds: 0.9 },
    ]);
  });

  it("treats a run of spaces and a line break as one gap", () => {
    expect(wordsFromCharacterAlignment(alignmentOf("a  b\nc")).map((w) => w.word)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(wordsFromCharacterAlignment(alignmentOf("a  b\nc"))[2]).toEqual({
      word: "c",
      startSeconds: 0.5,
      endSeconds: 0.6,
    });
  });

  it("has no words for an empty or blank alignment", () => {
    expect(wordsFromCharacterAlignment(alignmentOf(""))).toEqual([]);
    expect(wordsFromCharacterAlignment(alignmentOf(" \n "))).toEqual([]);
  });

  it("refuses lists of different lengths", () => {
    expect(() =>
      wordsFromCharacterAlignment({
        characters: ["a", "b"],
        character_start_times_seconds: [0, 0.1],
        character_end_times_seconds: [0.1],
      }),
    ).toThrow(RangeError);
  });
});
