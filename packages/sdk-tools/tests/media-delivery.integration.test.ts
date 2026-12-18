import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type AssembleDeliveryOptions,
  assembleDelivery,
  type DeliveryProbeExpectation,
  disableSubtitleTrack,
  MediaDeliveryError,
  probeDelivery,
} from "../src/media.js";
import { ffmpeg, ffprobeJson } from "./_media-fixtures.js";

const FRAME = { width: 320, height: 240, fps: 30, frames: 120 };

let dir: string;
const at = (name: string) => join(dir, name);

const options = (output: string): AssembleDeliveryOptions => ({
  video: at("video.mp4"),
  audioTracks: [
    { file: at("narrated.wav"), language: "por", title: "Narration", default: true },
    { file: at("music.wav"), language: "und", title: "Music only" },
  ],
  subtitles: {
    cues: [
      { start: 0.48, end: 1.9, text: "First line" },
      { start: 2.18, end: 3.2, text: "Second line" },
    ],
    language: "por",
    title: "Subtitles",
  },
  chapters: [
    { start: 0, end: 2, title: "Ask" },
    { start: 2, end: 4, title: "Answer" },
  ],
  metadata: { title: "Delivery test", comment: "Synthetic voice." },
  output,
  expect: FRAME,
});

const expectation: DeliveryProbeExpectation = {
  ...FRAME,
  audioTracks: 2,
  defaultAudioTrack: 0,
  defaultAudioLanguage: "por",
  subtitles: true,
  chapters: 2,
};

/** The enabled flag of the subtitle track, read from the bytes: the `tkhd` of the text `trak`. */
function subtitleTrackFlags(file: Buffer): number {
  for (let found = file.indexOf("trak"); found !== -1; found = file.indexOf("trak", found + 4)) {
    const trak = file.subarray(found - 4, found - 4 + file.readUInt32BE(found - 4));
    const hdlr = trak.indexOf("hdlr");
    if (!["sbtl", "subt", "text"].includes(trak.toString("latin1", hdlr + 12, hdlr + 16))) continue;
    return trak[trak.indexOf("tkhd") + 4 + 3]!;
  }
  throw new Error("no subtitle track");
}

let output: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "media-delivery-"));
  await ffmpeg(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x240:rate=30:duration=4",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    at("video.mp4"),
  );
  for (const [name, hz] of [
    ["narrated.wav", 440],
    ["music.wav", 220],
  ] as const) {
    await ffmpeg("-f", "lavfi", "-i", `sine=frequency=${hz}:duration=4`, "-ac", "2", at(name));
  }
  output = at("out/film.mp4");
  await assembleDelivery(options(output));
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("assembleDelivery", { timeout: 60_000 }, () => {
  it("delivers what the probe expects", async () => {
    expect(await probeDelivery(output, expectation)).toEqual([]);
  });

  it("tags each audio track with its language, name and default flag", async () => {
    const probe = (await ffprobeJson(output, "-show_streams", "-show_format")) as {
      streams: {
        codec_type: string;
        disposition: { default: number };
        tags?: Record<string, string>;
      }[];
      format: { tags: Record<string, string> };
    };
    const audio = probe.streams.filter((stream) => stream.codec_type === "audio");
    expect(
      audio.map((s) => [s.tags?.language, s.tags?.handler_name, s.disposition.default]),
    ).toEqual([
      ["por", "Narration", 1],
      ["und", "Music only", 0],
    ]);
    expect(probe.format.tags).toMatchObject({
      title: "Delivery test",
      comment: "Synthetic voice.",
    });
    const subtitles = probe.streams.find((stream) => stream.codec_type === "subtitle");
    expect(subtitles?.disposition.default).toBe(0);
  });

  it("turns the subtitle track off in its header, where players look", async () => {
    expect(subtitleTrackFlags(await readFile(output)) & 1).toBe(0);
  });

  it("leaves only the delivered file in the folder", async () => {
    expect(await readdir(at("out"))).toEqual(["film.mp4"]);
  });

  it("makes the first track the default when none is marked", async () => {
    const plain = at("plain/film.mp4");
    const base = options(plain);
    await assembleDelivery({
      ...base,
      audioTracks: base.audioTracks.map(({ default: _, ...track }) => track),
      subtitles: undefined,
      chapters: undefined,
    });
    expect(await probeDelivery(plain, { ...expectation, subtitles: false, chapters: 0 })).toEqual(
      [],
    );
  });

  it("writes nothing at the output when ffmpeg fails", async () => {
    await writeFile(at("broken.mp4"), "not a video");
    const broken = at("broken/film.mp4");
    const attempt = assembleDelivery({ ...options(broken), video: at("broken.mp4") });
    await expect(attempt).rejects.toBeInstanceOf(MediaDeliveryError);
    await expect(attempt).rejects.toMatchObject({
      code: "ffmpeg_failed",
      detail: { stderr: expect.stringContaining("broken.mp4") },
    });
    expect(await readdir(at("broken"))).toEqual([]);
  });

  it("writes nothing at the output when the result misses its expectation", async () => {
    const wrong = at("wrong/film.mp4");
    const attempt = assembleDelivery({ ...options(wrong), expect: { ...FRAME, width: 640 } });
    await expect(attempt).rejects.toMatchObject({
      code: "delivery_invalid",
      detail: { problems: ["size 320x240, expected 640x240"] },
    });
    expect(await readdir(at("wrong"))).toEqual([]);
  });

  it("refuses two default audio tracks before running ffmpeg", async () => {
    const base = options(at("twice/film.mp4"));
    await expect(
      assembleDelivery({
        ...base,
        audioTracks: base.audioTracks.map((track) => ({ ...track, default: true })),
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("refuses a language that is not an ISO 639-2 code", async () => {
    const base = options(at("lang/film.mp4"));
    await expect(
      assembleDelivery({
        ...base,
        audioTracks: [{ file: at("narrated.wav"), language: "pt-BR", title: "Narration" }],
      }),
    ).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("language"),
    });
  });

  it("refuses a missing input file by name", async () => {
    await expect(
      assembleDelivery({ ...options(at("gone/film.mp4")), video: at("nowhere.mp4") }),
    ).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("nowhere.mp4"),
    });
  });
});

describe("probeDelivery", { timeout: 60_000 }, () => {
  it("names each way a file differs from its expectation", async () => {
    expect(
      await probeDelivery(output, {
        ...expectation,
        frames: 121,
        fps: 25,
        audioTracks: 3,
        defaultAudioTrack: 1,
        defaultAudioLanguage: "eng",
        chapters: 3,
      }),
    ).toEqual(
      expect.arrayContaining([
        "frame rate 30/1, expected 25/1",
        "120 frames, expected 121",
        "2 audio tracks, expected 3",
        "audio track 1 must be the only default audio track",
        "2 chapters, expected 3",
      ]),
    );
  });

  it("names what a plain render lacks", async () => {
    expect(await probeDelivery(at("video.mp4"), expectation)).toEqual(
      expect.arrayContaining([
        "0 audio tracks, expected 2",
        "expected one mov_text subtitle track",
        "0 chapters, expected 2",
      ]),
    );
  });
});

describe("disableSubtitleTrack", () => {
  it("refuses a file with no subtitle track", async () => {
    await expect(disableSubtitleTrack(at("video.mp4"))).rejects.toMatchObject({
      code: "subtitle_track_missing",
    });
  });
});
