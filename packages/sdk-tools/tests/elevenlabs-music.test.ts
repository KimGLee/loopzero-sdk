/**
 * `createElevenLabsMusicGenerator` against a fake `fetch`. The request follows the reference of
 * `POST /v1/music` (https://elevenlabs.io/docs/api-reference/music/compose, read 2026-12-17):
 * `prompt`, `music_length_ms` between 3 000 and 600 000, `force_instrumental`, `model_id`, and the
 * audio file itself as the answer.
 */

import { describe, expect, it } from "vitest";

import {
  createElevenLabsMusicGenerator,
  type MediaFetch,
  MediaGenerationFailure,
} from "../src/media-generation.js";

const KEY = "music-provider-secret-0123456789";
/** An MP3 frame header followed by padding. */
const TRACK = Uint8Array.from([0xff, 0xfb, 0x90, 0x44, 0, 0, 0, 0]);

function fake(answer: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl: MediaFetch = async (url, init) => {
    calls.push({ url, init });
    return answer();
  };
  return { fetchImpl, calls };
}

const track = (type = "audio/mpeg") => new Response(TRACK, { headers: { "content-type": type } });

async function failureOf(call: Promise<unknown>): Promise<MediaGenerationFailure> {
  const error = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof MediaGenerationFailure)) throw new Error(`no failure: ${String(error)}`);
  return error;
}

describe("createElevenLabsMusicGenerator", () => {
  it("asks for an instrumental track of the requested length, with the key in its header", async () => {
    const { fetchImpl, calls } = fake(() => track());
    const generate = createElevenLabsMusicGenerator({
      apiKey: KEY,
      modelId: "music_v2_5",
      fetchImpl,
    });

    const music = await generate({
      prompt: "calm synth bed",
      instrumental: true,
      durationSeconds: 15,
    });

    expect(calls[0]?.url).toBe("https://api.elevenlabs.io/v1/music");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["xi-api-key"]).toBe(KEY);
    expect(headers.authorization).toBeUndefined();
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      prompt: "calm synth bed",
      music_length_ms: 15_000,
      force_instrumental: true,
      model_id: "music_v2_5",
    });
    expect(music).toEqual({ audio: TRACK, mimeType: "audio/mpeg", model: "music_v2_5" });
  });

  it("names the API's default model when none is set", async () => {
    const { fetchImpl, calls } = fake(() => track("application/octet-stream"));

    const music = await createElevenLabsMusicGenerator({ apiKey: KEY, fetchImpl })({
      prompt: "upbeat",
    });

    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      prompt: "upbeat",
      model_id: "music_v1",
    });
    expect(music.model).toBe("music_v1");
    expect(music.mimeType).toBe("audio/mpeg");
  });

  it("puts the lyrics into the prompt, since the API has no field for them", async () => {
    const { fetchImpl, calls } = fake(() => track());
    await createElevenLabsMusicGenerator({ apiKey: KEY, fetchImpl })({
      prompt: "folk song",
      lyrics: "la la la",
    });

    expect(JSON.parse(String(calls[0]?.init.body)).prompt).toBe(
      "folk song\n\nSing these lyrics:\nla la la",
    );
  });

  it("refuses, without a call, what the API cannot honour", async () => {
    const { fetchImpl, calls } = fake(() => track());
    const generate = createElevenLabsMusicGenerator({ apiKey: KEY, fetchImpl });

    const reasons = await Promise.all(
      [
        { prompt: "x", lyrics: "la", instrumental: true },
        { prompt: "x", durationSeconds: 2 },
        { prompt: "x", durationSeconds: 601 },
        { prompt: "x", format: "wav" as const },
      ].map(async (request) => (await failureOf(generate(request))).detail.reason),
    );

    expect(reasons).toEqual([
      "lyrics_with_instrumental",
      "duration_out_of_range",
      "duration_out_of_range",
      "unsupported_format",
    ]);
    expect(calls).toEqual([]);
  });

  it("fails with the status of an exhausted quota", async () => {
    const { fetchImpl } = fake(() =>
      Response.json({ detail: { message: "quota exceeded" } }, { status: 402 }),
    );
    const error = await failureOf(
      createElevenLabsMusicGenerator({ apiKey: KEY, fetchImpl })({ prompt: "x" }),
    );

    expect(error.operation).toBe("music");
    expect(error.code).toBe("payment_required");
    expect(error.message).not.toContain(KEY);
  });

  it("refuses a track larger than maxAudioBytes", async () => {
    const { fetchImpl } = fake(() => track());
    const error = await failureOf(
      createElevenLabsMusicGenerator({ apiKey: KEY, maxAudioBytes: 4, fetchImpl })({ prompt: "x" }),
    );

    expect(error.code).toBe("too_large");
  });
});
