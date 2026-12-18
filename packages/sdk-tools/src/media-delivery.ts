/**
 * Assembles a delivery MP4: the picture copied as it is, any number of AAC audio tracks with
 * exactly one default, optional mov_text subtitles that stay off until the viewer turns them on,
 * and chapters. The file is built in a temporary folder beside `output` and renamed into place
 * only after `probeDelivery` finds nothing wrong with it, so `output` is either the finished file
 * or untouched.
 */
import { access, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { ffmetadataChapters, toSrt } from "./internal/delivery-sidecars.js";
import { parseMediaOptions } from "./internal/media-options.js";
import { MediaProcessError, runMediaProcess } from "./internal/media-process.js";
import { MediaDeliveryError } from "./media-errors.js";
import { type DeliveryExpectation, expectationSchema, probeDelivery } from "./media-probe.js";
import { disableSubtitleTrack } from "./mp4-subtitle-track.js";

const AUDIO_BITRATE = "256k";
const AUDIO_SAMPLE_RATE = "48000";

export interface DeliveryAudioTrack {
  /** Any audio file ffmpeg can read; encoded to AAC 256 kb/s, 48 kHz, stereo. */
  readonly file: string;
  /** ISO 639-2 code, such as `eng`, `por` or `und`. */
  readonly language: string;
  /** Track name shown by players; also written as its handler name. */
  readonly title: string;
  /** At most one track may set this; when none does, the first track is the default. */
  readonly default?: boolean;
}

export interface DeliverySubtitleCue {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface DeliverySubtitles {
  /** The cues to write; give either these or `srtFile`. */
  readonly cues?: readonly DeliverySubtitleCue[];
  /** A SubRip file to use as it is; give either this or `cues`. */
  readonly srtFile?: string;
  readonly language: string;
  readonly title: string;
}

export interface DeliveryChapter {
  readonly start: number;
  readonly end: number;
  readonly title: string;
}

export interface AssembleDeliveryOptions {
  /** H.264 yuv420p video, copied without re-encoding. */
  readonly video: string;
  readonly audioTracks: readonly DeliveryAudioTrack[];
  readonly subtitles?: DeliverySubtitles;
  readonly chapters?: readonly DeliveryChapter[];
  readonly metadata: { readonly title: string; readonly comment?: string };
  readonly output: string;
  /** What the picture must be; the file is cut to `frames / fps` seconds. */
  readonly expect: DeliveryExpectation;
}

const language = z
  .string()
  .regex(/^[a-z]{3}$/, "language must be a three-letter ISO 639-2 code such as eng or und");
const text = z.string().min(1);
const span = { start: z.number().finite().nonnegative(), end: z.number().finite().positive() };
const ordered = (value: { start: number; end: number }) => value.end > value.start;

const optionsSchema = z.object({
  video: text,
  audioTracks: z
    .array(z.object({ file: text, language, title: text, default: z.boolean().optional() }))
    .min(1)
    .refine((tracks) => tracks.filter((track) => track.default).length <= 1, {
      message: "at most one audio track can be the default",
    }),
  subtitles: z
    .object({
      cues: z
        .array(z.object({ ...span, text }).refine(ordered, "a cue must end after it starts"))
        .min(1)
        .optional(),
      srtFile: text.optional(),
      language,
      title: text,
    })
    .refine((subtitles) => (subtitles.cues === undefined) !== (subtitles.srtFile === undefined), {
      message: "give exactly one of cues or srtFile",
    })
    .optional(),
  chapters: z
    .array(z.object({ ...span, title: text }).refine(ordered, "a chapter must end after it starts"))
    .optional(),
  metadata: z.object({ title: text, comment: z.string().optional() }),
  output: text,
  expect: expectationSchema,
});
type Options = z.output<typeof optionsSchema>;

async function requireInputs(options: Options): Promise<void> {
  const files = [
    options.video,
    ...options.audioTracks.map((track) => track.file),
    ...(options.subtitles?.srtFile ? [options.subtitles.srtFile] : []),
  ];
  for (const file of files) {
    await access(file).catch((cause: unknown) => {
      throw new MediaDeliveryError("invalid_input", `input file not found: ${file}`, {}, { cause });
    });
  }
}

const defaultTrack = (options: Options) =>
  Math.max(
    0,
    options.audioTracks.findIndex((track) => track.default),
  );

function audioTrackArgs(options: Options): string[] {
  const chosen = defaultTrack(options);
  return options.audioTracks.flatMap((track, i) => [
    `-disposition:a:${i}`,
    i === chosen ? "default" : "0",
    `-metadata:s:a:${i}`,
    `language=${track.language}`,
    `-metadata:s:a:${i}`,
    `title=${track.title}`,
    `-metadata:s:a:${i}`,
    `handler_name=${track.title}`,
  ]);
}

function subtitleArgs(subtitles: Options["subtitles"]): string[] {
  if (!subtitles) return [];
  return [
    "-c:s",
    "mov_text",
    "-disposition:s:0",
    "0",
    "-metadata:s:s:0",
    `language=${subtitles.language}`,
    "-metadata:s:s:0",
    `title=${subtitles.title}`,
    "-metadata:s:s:0",
    `handler_name=${subtitles.title}`,
  ];
}

interface Sidecars {
  readonly srt?: string;
  readonly chapters: string;
}

async function writeSidecars(options: Options, work: string): Promise<Sidecars> {
  const chapters = join(work, "chapters.txt");
  await writeFile(chapters, ffmetadataChapters(options.chapters ?? []));
  const { subtitles } = options;
  if (!subtitles?.cues) return { srt: subtitles?.srtFile, chapters };
  const srt = join(work, "subtitles.srt");
  await writeFile(srt, toSrt(subtitles.cues));
  return { srt, chapters };
}

function inputArgs(options: Options, sidecars: Sidecars): { args: string[]; maps: string[] } {
  const audio = options.audioTracks.flatMap((track) => ["-i", track.file]);
  const subtitles = sidecars.srt ? ["-i", sidecars.srt] : [];
  const metadataInput = String(1 + options.audioTracks.length + (sidecars.srt ? 1 : 0));
  const maps = [
    ...["-map", "0:v:0"],
    ...options.audioTracks.flatMap((_, i) => ["-map", `${i + 1}:a:0`]),
    ...(sidecars.srt ? ["-map", `${options.audioTracks.length + 1}:s:0`] : []),
    ...["-map_metadata", metadataInput, "-map_chapters", metadataInput],
  ];
  const args = ["-i", options.video, ...audio, ...subtitles, "-f", "ffmetadata"];
  return { args: [...args, "-i", sidecars.chapters], maps };
}

function ffmpegArgs(options: Options, sidecars: Sidecars, made: string): string[] {
  const { args, maps } = inputArgs(options, sidecars);
  const { metadata, expect } = options;
  return [
    ...["-v", "error", "-nostdin", "-y", ...args, ...maps],
    ...["-c:v", "copy", "-c:a", "aac", "-b:a", AUDIO_BITRATE, "-ar", AUDIO_SAMPLE_RATE, "-ac", "2"],
    ...["-t", String(expect.frames / expect.fps)],
    ...audioTrackArgs(options),
    ...subtitleArgs(options.subtitles),
    ...["-metadata", `title=${metadata.title}`],
    ...(metadata.comment === undefined ? [] : ["-metadata", `comment=${metadata.comment}`]),
    ...["-movflags", "+faststart", made],
  ];
}

async function runFfmpeg(args: string[], output: string): Promise<void> {
  try {
    await runMediaProcess("ffmpeg", args);
  } catch (error) {
    if (!(error instanceof MediaProcessError)) throw error;
    throw new MediaDeliveryError(
      "ffmpeg_failed",
      `ffmpeg could not assemble ${output}: ${error.stderr}`,
      { stderr: error.stderr },
      { cause: error },
    );
  }
}

async function verify(options: Options, made: string): Promise<void> {
  const problems = await probeDelivery(made, {
    ...options.expect,
    audioTracks: options.audioTracks.length,
    defaultAudioTrack: defaultTrack(options),
    defaultAudioLanguage: options.audioTracks[defaultTrack(options)]!.language,
    subtitles: options.subtitles !== undefined,
    chapters: options.chapters?.length ?? 0,
  });
  if (problems.length > 0) {
    throw new MediaDeliveryError(
      "delivery_invalid",
      `the assembled file is wrong: ${problems.join("; ")}`,
      { problems },
    );
  }
}

/** Assembles the delivery at `options.output` and returns that path. */
export async function assembleDelivery(options: AssembleDeliveryOptions): Promise<string> {
  const parsed = parseMediaOptions(
    optionsSchema,
    options,
    (message) => new MediaDeliveryError("invalid_input", message),
  );
  await requireInputs(parsed);
  await mkdir(dirname(parsed.output), { recursive: true });
  const work = await mkdtemp(join(dirname(parsed.output), ".assemble-"));
  try {
    const made = join(work, "delivery.mp4");
    await runFfmpeg(ffmpegArgs(parsed, await writeSidecars(parsed, work), made), parsed.output);
    if (parsed.subtitles) await disableSubtitleTrack(made);
    await verify(parsed, made);
    await rename(made, parsed.output);
    return parsed.output;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
