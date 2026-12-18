/**
 * Checks a delivered MP4 against what it must be, with ffprobe, and names every difference. An
 * empty list means the file is right.
 */
import { z } from "zod";
import { parseMediaOptions } from "./internal/media-options.js";
import { MediaProcessError, runMediaProcess } from "./internal/media-process.js";
import { MediaDeliveryError } from "./media-errors.js";

/** Largest gap allowed between an audio track's duration and the film's, in seconds. */
const AUDIO_DURATION_TOLERANCE_SECONDS = 0.05;

/** What the picture must be. */
export interface DeliveryExpectation {
  readonly width: number;
  readonly height: number;
  /** Whole frames per second; the stream must report `${fps}/1`. */
  readonly fps: number;
  /** Exact frame count, counted by decoding. */
  readonly frames: number;
}

export interface DeliveryProbeExpectation extends DeliveryExpectation {
  /** Number of audio tracks, each AAC 48000 Hz stereo lasting `frames / fps` seconds. */
  readonly audioTracks: number;
  /** Index among the audio tracks of the only one marked default. */
  readonly defaultAudioTrack: number;
  /** ISO 639-2 code the default audio track is tagged with. */
  readonly defaultAudioLanguage: string;
  /** Whether the file carries exactly one mov_text subtitle track, off by default. */
  readonly subtitles: boolean;
  readonly chapters: number;
}

const positiveInt = z.number().int().positive();
export const expectationSchema = z.object({
  width: positiveInt,
  height: positiveInt,
  fps: positiveInt,
  frames: positiveInt,
});

const probeExpectationSchema = expectationSchema.extend({
  audioTracks: z.number().int().nonnegative(),
  defaultAudioTrack: z.number().int().nonnegative(),
  defaultAudioLanguage: z.string(),
  subtitles: z.boolean(),
  chapters: z.number().int().nonnegative(),
});

const streamSchema = z.object({
  codec_type: z.string(),
  codec_name: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  pix_fmt: z.string().optional(),
  r_frame_rate: z.string().optional(),
  nb_frames: z.string().optional(),
  nb_read_frames: z.string().optional(),
  sample_rate: z.string().optional(),
  channels: z.number().optional(),
  duration: z.string().optional(),
  disposition: z.object({ default: z.number() }).optional(),
  tags: z.record(z.string(), z.string()).optional(),
});
type Stream = z.infer<typeof streamSchema>;

const probeSchema = z.object({
  streams: z.array(streamSchema),
  chapters: z.array(z.unknown()).default([]),
});
type Probe = z.infer<typeof probeSchema>;

async function runProbe(file: string): Promise<Probe> {
  const args = ["-v", "error", "-count_frames", "-show_streams", "-show_chapters"];
  try {
    const stdout = await runMediaProcess("ffprobe", [...args, "-of", "json", file]);
    return probeSchema.parse(JSON.parse(stdout.toString("utf8")));
  } catch (error) {
    if (!(error instanceof MediaProcessError)) throw error;
    throw new MediaDeliveryError(
      "ffmpeg_failed",
      `ffprobe could not read ${file}`,
      {
        stderr: error.stderr,
      },
      { cause: error },
    );
  }
}

function videoProblems(video: Stream | undefined, expected: DeliveryExpectation): string[] {
  if (!video) return ["no video stream"];
  const problems: string[] = [];
  const frames = Number(video.nb_read_frames ?? video.nb_frames);
  if (video.width !== expected.width || video.height !== expected.height) {
    problems.push(
      `size ${video.width}x${video.height}, expected ${expected.width}x${expected.height}`,
    );
  }
  if (video.codec_name !== "h264") problems.push(`codec ${video.codec_name}, expected h264`);
  if (video.pix_fmt !== "yuv420p") problems.push(`pixel format ${video.pix_fmt}, expected yuv420p`);
  if (video.r_frame_rate !== `${expected.fps}/1`) {
    problems.push(`frame rate ${video.r_frame_rate}, expected ${expected.fps}/1`);
  }
  if (frames !== expected.frames) problems.push(`${frames} frames, expected ${expected.frames}`);
  return problems;
}

function audioTrackProblems(track: Stream, i: number, seconds: number): string[] {
  const problems: string[] = [];
  if (track.codec_name !== "aac" || track.sample_rate !== "48000" || track.channels !== 2) {
    problems.push(
      `audio track ${i} is ${track.codec_name} ${track.sample_rate} Hz x${track.channels}, expected aac 48000 Hz x2`,
    );
  }
  if (!(Math.abs(Number(track.duration) - seconds) <= AUDIO_DURATION_TOLERANCE_SECONDS)) {
    problems.push(`audio track ${i} lasts ${track.duration} s, expected ${seconds}`);
  }
  return problems;
}

function audioProblems(audio: readonly Stream[], expected: DeliveryProbeExpectation): string[] {
  const seconds = expected.frames / expected.fps;
  const problems = audio.flatMap((track, i) => audioTrackProblems(track, i, seconds));
  if (audio.length !== expected.audioTracks) {
    problems.unshift(`${audio.length} audio tracks, expected ${expected.audioTracks}`);
  }
  const defaults = audio.map((track) => track.disposition?.default ?? 0);
  const onlyExpected = defaults.every(
    (flag, i) => (flag === 1) === (i === expected.defaultAudioTrack),
  );
  if (audio.length > 0 && !onlyExpected) {
    problems.push(`audio track ${expected.defaultAudioTrack} must be the only default audio track`);
  }
  const language = audio[expected.defaultAudioTrack]?.tags?.language;
  if (audio.length > 0 && language !== expected.defaultAudioLanguage) {
    problems.push(
      `audio track ${expected.defaultAudioTrack} is tagged ${language}, expected ${expected.defaultAudioLanguage}`,
    );
  }
  return problems;
}

function subtitleProblems(subtitles: readonly Stream[], expected: boolean): string[] {
  if (!expected) {
    return subtitles.length === 0 ? [] : [`${subtitles.length} subtitle tracks, expected none`];
  }
  const [track] = subtitles;
  if (subtitles.length !== 1 || track?.codec_name !== "mov_text") {
    return ["expected one mov_text subtitle track"];
  }
  return track.disposition?.default === 0 ? [] : ["the subtitles must be off by default"];
}

/** Every way `file` differs from `expectations`; empty when it is right. */
export async function probeDelivery(
  file: string,
  expectations: DeliveryProbeExpectation,
): Promise<string[]> {
  const expected = parseMediaOptions(
    probeExpectationSchema,
    expectations,
    (message) => new MediaDeliveryError("invalid_input", message),
  );
  const { streams, chapters } = await runProbe(file);
  const byType = (type: string) => streams.filter((stream) => stream.codec_type === type);
  return [
    ...videoProblems(byType("video")[0], expected),
    ...audioProblems(byType("audio"), expected),
    ...subtitleProblems(byType("subtitle"), expected.subtitles),
    ...(chapters.length === expected.chapters
      ? []
      : [`${chapters.length} chapters, expected ${expected.chapters}`]),
  ];
}
