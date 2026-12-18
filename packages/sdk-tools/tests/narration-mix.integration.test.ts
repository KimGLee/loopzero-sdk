import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mixNarration, NarrationMixError } from "../src/media.js";
import {
  decodeChannels,
  ffmpeg,
  ffprobeJson,
  toneAmplitude,
  truePeakDb,
} from "./_media-fixtures.js";

const RATE = 48_000;
const DURATION = 8;
const MUSIC_HZ = 110;

let dir: string;
const at = (name: string) => join(dir, name);
/** Two takes of band-limited, syllable-shaped noise: nothing near the music's 110 Hz. */
const takes = () => [
  { file: at("take-1.wav"), start: 2, gainDb: 0 },
  { file: at("take-2.wav"), start: 5, gainDb: -1 },
];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "narration-mix-"));
  for (const [name, seed, rate] of [
    ["take-1.wav", 7, 44_100],
    ["take-2.wav", 8, 48_000],
  ] as const) {
    await ffmpeg(
      "-f",
      "lavfi",
      "-i",
      `anoisesrc=color=pink:seed=${seed}:duration=1.2:amplitude=0.3,highpass=f=800,lowpass=f=3000,tremolo=f=4:d=0.7`,
      "-ar",
      String(rate),
      "-ac",
      "1",
      at(name),
    );
  }
  for (const [name, amplitude] of [
    ["music.wav", 0.5],
    ["loud-music.wav", 0.97],
  ] as const) {
    const tone = `${amplitude}*sin(2*PI*${MUSIC_HZ}*t)`;
    await ffmpeg("-f", "lavfi", "-i", `aevalsrc=${tone}|${tone}:s=44100:d=${DURATION}`, at(name));
  }
  await mixNarration({
    music: at("music.wav"),
    takes: takes(),
    duration: DURATION,
    output: at("mix.wav"),
    voiceStemOutput: at("voice.wav"),
  });
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const window = (samples: Float32Array, from: number, to: number) =>
  samples.subarray(Math.round(from * RATE), Math.round(to * RATE));

describe("mixNarration", { timeout: 60_000 }, () => {
  it("writes a stereo 48 kHz float WAV as long as the film", async () => {
    const probe = (await ffprobeJson(at("mix.wav"), "-show_streams")) as {
      streams: { codec_name: string; sample_rate: string; channels: number; duration: string }[];
    };
    expect(probe.streams).toHaveLength(1);
    expect(probe.streams[0]).toMatchObject({
      codec_name: "pcm_f32le",
      sample_rate: "48000",
      channels: 2,
    });
    expect(Number(probe.streams[0]?.duration)).toBeCloseTo(DURATION, 6);
  });

  it("ducks the music by 12.8 dB under the voice", async () => {
    const [left] = await decodeChannels(at("mix.wav"), 2);
    const open = toneAmplitude(window(left!, 0.5, 1.5), MUSIC_HZ);
    const ducked = toneAmplitude(window(left!, 2.3, 3.1), MUSIC_HZ);
    expect(20 * Math.log10(open / ducked)).toBeCloseTo(12.8, 0);
    // The music before any voice is the input raised by the +1.85 dB master gain.
    const [music] = await decodeChannels(at("music.wav"), 2);
    const input = toneAmplitude(window(music!, 0.5, 1.5), MUSIC_HZ);
    expect(20 * Math.log10(open / input)).toBeCloseTo(1.85, 1);
  });

  it("writes a voice stem that is silent before the first take and carries the voice", async () => {
    const [left, right] = await decodeChannels(at("voice.wav"), 2);
    expect(window(left!, 0, 1.5).every((x) => x === 0)).toBe(true);
    const rmsDb = (samples: Float32Array) =>
      10 * Math.log10(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
    expect(rmsDb(window(left!, 2.1, 3.1))).toBeGreaterThan(-25);
    // The room differs between channels: the stem is stereo, not one channel copied twice.
    expect(window(left!, 2.1, 3.1)).not.toEqual(window(right!, 2.1, 3.1));
  });

  it("gives byte-identical output for the same input", async () => {
    await mixNarration({
      music: at("music.wav"),
      takes: takes(),
      duration: DURATION,
      output: at("mix-again.wav"),
    });
    expect((await readFile(at("mix-again.wav"))).equals(await readFile(at("mix.wav")))).toBe(true);
  });

  it("holds the true peak of a loud mix under -1 dBTP", async () => {
    await mixNarration({
      music: at("loud-music.wav"),
      takes: takes().map((take) => ({ ...take, gainDb: 8 })),
      duration: DURATION,
      bed: [
        [0, 0],
        [8, 2],
      ],
      output: at("loud.wav"),
    });
    const channels = await decodeChannels(at("loud.wav"), 2);
    const samplePeak = channels.reduce(
      (peak, channel) => channel.reduce((max, x) => Math.max(max, Math.abs(x)), peak),
      0,
    );
    expect(20 * Math.log10(samplePeak)).toBeLessThanOrEqual(-1.8 + 1e-4);
    expect(await truePeakDb(at("loud.wav"))).toBeLessThan(-1);
  });

  it("refuses overlapping takes and writes nothing", async () => {
    const attempt = mixNarration({
      music: at("music.wav"),
      takes: [
        { file: at("take-1.wav"), start: 2, gainDb: 0 },
        { file: at("take-2.wav"), start: 2.5, gainDb: 0 },
      ],
      duration: DURATION,
      output: at("overlap.wav"),
    });
    await expect(attempt).rejects.toBeInstanceOf(NarrationMixError);
    await expect(attempt).rejects.toMatchObject({ code: "take_overlap" });
    await expect(access(at("overlap.wav"))).rejects.toThrow();
  });

  it("refuses a take that runs past the end of the film", async () => {
    await expect(
      mixNarration({
        music: at("music.wav"),
        takes: [{ file: at("take-1.wav"), start: 7.5, gainDb: 0 }],
        duration: DURATION,
        output: at("past.wav"),
      }),
    ).rejects.toMatchObject({ code: "take_past_end" });
  });

  it("validates its options before decoding anything", async () => {
    await expect(
      mixNarration({ music: at("music.wav"), takes: [], duration: 0, output: at("x.wav") }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      mixNarration({
        music: at("music.wav"),
        takes: [],
        duration: DURATION,
        bed: [
          [4, 0],
          [2, -3],
        ],
        output: at("x.wav"),
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("names the file ffmpeg could not decode", async () => {
    await expect(
      mixNarration({
        music: at("missing.wav"),
        takes: [],
        duration: DURATION,
        output: at("x.wav"),
      }),
    ).rejects.toMatchObject({
      code: "decode_failed",
      message: expect.stringContaining("missing.wav"),
    });
  });
});
