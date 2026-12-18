/**
 * Mixes narration takes over a music bed into the final stereo soundtrack, with deterministic DSP
 * in TypeScript: ffmpeg only decodes the inputs. The same inputs always give the same bytes.
 *
 * Per take: the voice chain of `internal/narration-voice.ts`, placed at its start. Then a small
 * room per channel, the music ducked under the voice, +1.85 dB on the sum and a stereo-linked
 * look-ahead limiter with a -1.8 dBFS ceiling.
 */
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { dbToGain, rms, secondsToSamples } from "./internal/dsp-envelope.js";
import { parseMediaOptions } from "./internal/media-options.js";
import { type BedPoint, duckMusic } from "./internal/narration-ducking.js";
import { limitStereo } from "./internal/narration-limiter.js";
import { addRoom } from "./internal/narration-room.js";
import { placeTakes } from "./internal/narration-timeline.js";
import { processVoice } from "./internal/narration-voice.js";
import { decodePcm, encodeFloatWav } from "./internal/pcm-io.js";
import { NarrationMixError } from "./media-errors.js";

/** Every input is resampled to this rate, and the mix is written at it. */
export const NARRATION_SAMPLE_RATE = 48_000;
const MASTER_GAIN_DB = 1.85;

export type { BedPoint as NarrationBedPoint };

export interface NarrationTake {
  /** Any audio file ffmpeg can read; mixed to mono. */
  readonly file: string;
  /** Seconds into the film where the take's first sample lands. */
  readonly start: number;
  /** Gain applied after the voice chain, in dB. Default 0. */
  readonly gainDb?: number;
}

export interface MixNarrationOptions {
  /** The music, any file ffmpeg can read; mixed to stereo, cut or padded with silence to fit. */
  readonly music: string;
  /** In film order: each must start at or after the end of the one before it. */
  readonly takes: readonly NarrationTake[];
  /** Length of the mix in seconds. */
  readonly duration: number;
  /** Music level over time as `[seconds, dB]` points with rising seconds. Default flat 0 dB. */
  readonly bed?: readonly BedPoint[];
  /** Where the stereo 48 kHz 32-bit float WAV is written. */
  readonly output: string;
  /** Where to write the voice alone (with its room, before the master gain), same format. */
  readonly voiceStemOutput?: string;
}

export interface NarrationMixResult {
  readonly output: string;
  readonly voiceStemOutput?: string;
  /** Samples per channel in each written file. */
  readonly samples: number;
}

const finite = z.number().finite();
const optionsSchema = z.object({
  music: z.string().min(1),
  takes: z.array(
    z.object({ file: z.string().min(1), start: finite.nonnegative(), gainDb: finite.optional() }),
  ),
  duration: finite.positive(),
  bed: z
    .array(z.tuple([finite.nonnegative(), finite]))
    .refine((points) => points.every((point, i) => i === 0 || point[0] > points[i - 1]![0]), {
      message: "bed points must have strictly rising seconds",
    })
    .optional(),
  output: z.string().min(1),
  voiceStemOutput: z.string().min(1).optional(),
});

function fitLength(channels: readonly Float32Array[], total: number): Float32Array[] {
  return channels.map((channel) => {
    const out = new Float32Array(total);
    out.set(channel.subarray(0, total));
    return out;
  });
}

async function decodeTakes(takes: readonly NarrationTake[]): Promise<Float32Array[]> {
  const decoded: Float32Array[] = [];
  for (const [i, take] of takes.entries()) {
    const [mono] = await decodePcm(take.file, 1, NARRATION_SAMPLE_RATE);
    if (!mono || rms(mono) === 0) {
      throw new NarrationMixError("silent_take", `take ${i} (${take.file}) is silent`);
    }
    decoded.push(mono);
  }
  return decoded;
}

function voiceTrack(takes: readonly NarrationTake[], decoded: Float32Array[], total: number) {
  const spans = placeTakes(
    takes.map((take) => take.start),
    decoded.map((samples) => samples.length),
    total,
    NARRATION_SAMPLE_RATE,
  );
  const voice = new Float32Array(total);
  spans.forEach((span, i) => {
    voice.set(processVoice(decoded[i]!, takes[i]!.gainDb ?? 0, NARRATION_SAMPLE_RATE), span.start);
  });
  return { voice, spans };
}

export async function mixNarration(options: MixNarrationOptions): Promise<NarrationMixResult> {
  const parsed = parseMediaOptions(
    optionsSchema,
    options,
    (message) => new NarrationMixError("invalid_input", message),
  );
  const total = secondsToSamples(parsed.duration, NARRATION_SAMPLE_RATE);
  const music = fitLength(await decodePcm(parsed.music, 2, NARRATION_SAMPLE_RATE), total);
  const { voice, spans } = voiceTrack(parsed.takes, await decodeTakes(parsed.takes), total);
  const voiced = addRoom(voice, NARRATION_SAMPLE_RATE);
  const ducked = duckMusic(music, spans, parsed.bed ?? [], NARRATION_SAMPLE_RATE);
  const master = dbToGain(MASTER_GAIN_DB);
  const summed = voiced.map((channel, c) =>
    channel.map((sample, i) => (sample + ducked[c]![i]!) * master),
  );
  const mix = limitStereo(summed, NARRATION_SAMPLE_RATE);
  if (parsed.voiceStemOutput) {
    await writeFile(parsed.voiceStemOutput, encodeFloatWav(voiced, NARRATION_SAMPLE_RATE));
  }
  await writeFile(parsed.output, encodeFloatWav(mix, NARRATION_SAMPLE_RATE));
  return { output: parsed.output, voiceStemOutput: parsed.voiceStemOutput, samples: total };
}
