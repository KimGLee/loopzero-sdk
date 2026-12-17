/**
 * Speech paid for once: the speech caches, their key, and `createCachedSpeech` over a fake
 * synthesizer and a fake spend gate that record every call.
 */

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createCachedSpeech,
  createFileSpeechCache,
  createMemorySpeechCache,
  type SpeechCacheEntry,
  type SpendGate,
  speechCacheKey,
  type TimedSpeech,
  type TimedSpeechSynthesizer,
  VoiceProviderFailure,
} from "../src/voice.js";

/** A synthesizer that records each text and fails on the texts in `failOn`. */
function recordingSynthesizer(failOn: readonly string[] = []) {
  const spoken: string[] = [];
  const synthesize: TimedSpeechSynthesizer = async (text) => {
    spoken.push(text);
    if (failOn.includes(text)) throw new VoiceProviderFailure("speech", "upstream_error");
    return {
      audio: new TextEncoder().encode(`audio of ${text}`),
      mimeType: "audio/mpeg",
      words: [{ word: text, startSeconds: 0, endSeconds: 1 }],
      durationSeconds: 1,
    } satisfies TimedSpeech;
  };
  return { synthesize, spoken };
}

/** A spend gate that records reservations and releases, and refuses past `capUsd`. */
function recordingGate(capUsd = Number.POSITIVE_INFINITY) {
  const reserved: number[] = [];
  const released: string[] = [];
  const gate: SpendGate = {
    async reserve(costUsd) {
      if (costUsd > capUsd) return null;
      reserved.push(costUsd);
      return `reservation-${reserved.length}`;
    },
    async release(reservation) {
      released.push(reservation);
    },
  };
  return { gate, reserved, released };
}

/** One US cent per character. */
const centPerChar = (text: string) => text.length / 100;

describe("createCachedSpeech", () => {
  it("speaks a text once: the second batch calls neither the provider nor the gate", async () => {
    const { synthesize, spoken } = recordingSynthesizer();
    const { gate, reserved } = recordingGate();
    const speech = createCachedSpeech({
      synthesize,
      cache: createMemorySpeechCache(),
      identity: ["eleven_multilingual_v2", "voice-1"],
      price: centPerChar,
      spend: gate,
    });

    const first = await speech.speakAll(["Hello"]);
    const second = await speech.speakAll(["Hello"]);

    expect(spoken).toEqual(["Hello"]);
    expect(reserved).toEqual([0.05]);
    expect(first).toMatchObject({ status: "spoken", lines: [{ cached: false }] });
    expect(second.status).toBe("spoken");
    if (second.status !== "spoken") return;
    expect(second.lines[0]).toMatchObject({
      cached: true,
      mimeType: "audio/mpeg",
      words: [{ word: "Hello", startSeconds: 0, endSeconds: 1 }],
      durationSeconds: 1,
    });
    expect(new TextDecoder().decode(second.lines[0]?.audio)).toBe("audio of Hello");
  });

  it("reserves, in one call, the price of the lines the cache does not hold", async () => {
    const cache = createMemorySpeechCache();
    const warm = recordingSynthesizer();
    await createCachedSpeech({ synthesize: warm.synthesize, cache, identity: ["m", "v"] }).speakAll(
      ["beta"],
    );
    const { synthesize, spoken } = recordingSynthesizer();
    const { gate, reserved } = recordingGate();

    const batch = await createCachedSpeech({
      synthesize,
      cache,
      identity: ["m", "v"],
      price: centPerChar,
      spend: gate,
    }).speakAll(["alpha", "beta", "gamma"]);

    expect(spoken).toEqual(["alpha", "gamma"]);
    expect(reserved).toEqual([0.1]);
    expect(batch.status === "spoken" && batch.lines.map((l) => l.cached)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("keys the cache on the identity too: another voice speaks the text again", async () => {
    const cache = createMemorySpeechCache();
    const { synthesize, spoken } = recordingSynthesizer();
    await createCachedSpeech({ synthesize, cache, identity: ["m", "v1"] }).speakAll(["Hi"]);
    await createCachedSpeech({ synthesize, cache, identity: ["m", "v2"] }).speakAll(["Hi"]);

    expect(spoken).toEqual(["Hi", "Hi"]);
  });

  it("speaks nothing and reports the cost when the gate refuses the reservation", async () => {
    const { synthesize, spoken } = recordingSynthesizer();
    const { gate } = recordingGate(0.01);

    const batch = await createCachedSpeech({
      synthesize,
      cache: createMemorySpeechCache(),
      identity: ["m", "v"],
      price: centPerChar,
      spend: gate,
    }).speakAll(["one", "two"]);

    expect(batch).toEqual({ status: "over_cap", costUsd: 0.06 });
    expect(spoken).toEqual([]);
  });

  it("gives the reservation back when the first line fails", async () => {
    const { synthesize } = recordingSynthesizer(["one"]);
    const { gate, released } = recordingGate();

    const call = createCachedSpeech({
      synthesize,
      cache: createMemorySpeechCache(),
      identity: ["m", "v"],
      price: centPerChar,
      spend: gate,
    }).speakAll(["one", "two"]);

    await expect(call).rejects.toBeInstanceOf(VoiceProviderFailure);
    expect(released).toEqual(["reservation-1"]);
  });

  it("keeps the reservation when a later line fails, and keeps the line already paid for", async () => {
    const cache = createMemorySpeechCache();
    const failing = recordingSynthesizer(["two"]);
    const { gate, released } = recordingGate();
    const options = { cache, identity: ["m", "v"], price: centPerChar, spend: gate };

    await expect(
      createCachedSpeech({ ...options, synthesize: failing.synthesize }).speakAll(["one", "two"]),
    ).rejects.toBeInstanceOf(VoiceProviderFailure);
    expect(released).toEqual([]);

    const retry = recordingSynthesizer();
    await createCachedSpeech({ ...options, synthesize: retry.synthesize }).speakAll(["one", "two"]);
    expect(retry.spoken).toEqual(["two"]);
  });

  it("reserves nothing without a price", async () => {
    const { synthesize, spoken } = recordingSynthesizer();

    const batch = await createCachedSpeech({
      synthesize,
      cache: createMemorySpeechCache(),
      identity: ["m", "v"],
    }).speakAll(["Hi"]);

    expect(batch.status).toBe("spoken");
    expect(spoken).toEqual(["Hi"]);
  });

  it("refuses a spend gate without a price at build time, since nothing would be reserved", () => {
    const { synthesize } = recordingSynthesizer();
    expect(() =>
      createCachedSpeech({
        synthesize,
        cache: createMemorySpeechCache(),
        identity: ["m", "v"],
        spend: recordingGate().gate,
      }),
    ).toThrow(/spend needs a price/);
  });

  it("refuses an empty line before anything is reserved", async () => {
    const { synthesize, spoken } = recordingSynthesizer();
    const { gate, reserved } = recordingGate();

    const call = createCachedSpeech({
      synthesize,
      cache: createMemorySpeechCache(),
      identity: ["m", "v"],
      price: centPerChar,
      spend: gate,
    }).speakAll(["one", "  "]);

    await expect(call).rejects.toMatchObject({ code: "invalid_request" });
    expect(reserved).toEqual([]);
    expect(spoken).toEqual([]);
  });
});

describe("speechCacheKey", () => {
  it("is a stable sha256 hex digest of its parts", () => {
    const key = speechCacheKey("eleven_multilingual_v2", "voice-1", "Hello");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(speechCacheKey("eleven_multilingual_v2", "voice-1", "Hello")).toBe(key);
    expect(speechCacheKey("eleven_multilingual_v2", "voice-2", "Hello")).not.toBe(key);
  });

  it("does not let a line break inside a part pass for a boundary between parts", () => {
    expect(speechCacheKey("a\nb")).not.toBe(speechCacheKey("a", "b"));
  });
});

const ENTRY: SpeechCacheEntry = {
  audio: Uint8Array.from([1, 2, 3, 255]),
  mimeType: "audio/mpeg",
  words: [{ word: "Go", startSeconds: 0.1, endSeconds: 0.5 }],
  durationSeconds: 0.5,
};

describe("createMemorySpeechCache", () => {
  it("returns what was put, and undefined for a key never put", async () => {
    const cache = createMemorySpeechCache();
    await cache.put("k", ENTRY);
    expect(await cache.get("k")).toEqual(ENTRY);
    expect(await cache.get("other")).toBeUndefined();
  });
});

describe("createFileSpeechCache", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });
  const freshDir = async () => {
    const dir = await mkdtemp(join(tmpdir(), "speech-cache-"));
    dirs.push(dir);
    return join(dir, "cache");
  };

  it("reads back what it wrote, from a new store over the same directory", async () => {
    const dir = await freshDir();
    const key = speechCacheKey("m", "v", "Go");
    await createFileSpeechCache(dir).put(key, ENTRY);

    expect(await createFileSpeechCache(dir).get(key)).toEqual(ENTRY);
    expect((await readdir(dir)).sort()).toEqual([`${key}.bin`, `${key}.json`]);
  });

  it("keeps an entry without words or duration as it was put", async () => {
    const dir = await freshDir();
    const score = { audio: Uint8Array.from([9]), mimeType: "audio/mpeg" };
    await createFileSpeechCache(dir).put("score", score);

    expect(await createFileSpeechCache(dir).get("score")).toEqual(score);
  });

  it("returns undefined for a key never put, even before the directory exists", async () => {
    expect(await createFileSpeechCache(await freshDir()).get("missing")).toBeUndefined();
  });

  it("refuses a key that could name a file outside its directory", async () => {
    const cache = createFileSpeechCache(await freshDir());
    await expect(cache.put("../escape", ENTRY)).rejects.toThrow(TypeError);
    await expect(cache.get("a/b")).rejects.toThrow(TypeError);
  });
});
