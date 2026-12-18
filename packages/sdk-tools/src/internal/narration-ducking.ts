/**
 * The music under the voice. Each take raises an envelope with a raised-cosine curve from 385 ms
 * before its first sample to full at that sample, holds it through the take, and lowers it over
 * 710 ms after its last sample; where envelopes overlap the larger wins. The music gain in dB is
 * `bed - env * (12.8 + bed)`, so at full envelope the music sits at -12.8 dB whatever the bed
 * says, and while the envelope is up the music is crossfaded toward a copy with a -2.1 dB bell
 * at 1960 Hz, making room for the voice's presence band.
 */
import { applyBiquad, peaking } from "./dsp-biquad.js";
import { dbToGain, secondsToSamples } from "./dsp-envelope.js";
import type { SampleSpan } from "./narration-timeline.js";

const ATTACK_SECONDS = 0.385;
const RELEASE_SECONDS = 0.71;
const DUCK_DB = 12.8;
const DIP = { frequency: 1960, q: 0.66, gainDb: -2.1 } as const;

/** A bed point: seconds into the film and the music level there in dB. */
export type BedPoint = readonly [seconds: number, db: number];

const raisedCosine = (phase: number) => 0.5 - 0.5 * Math.cos(Math.PI * phase);

function raise(env: Float32Array, span: SampleSpan, attack: number, release: number) {
  const put = (i: number, value: number) => {
    if (i >= 0 && i < env.length && value > env[i]!) env[i] = value;
  };
  for (let i = span.start - attack; i < span.start; i++) {
    put(i, raisedCosine((i - (span.start - attack)) / attack));
  }
  for (let i = span.start; i < span.end; i++) put(i, 1);
  const last = span.end - 1;
  for (let i = last + 1; i <= last + release; i++) put(i, raisedCosine(1 - (i - last) / release));
}

export function duckingEnvelope(
  spans: readonly SampleSpan[],
  total: number,
  sampleRate: number,
): Float32Array {
  const env = new Float32Array(total);
  const attack = secondsToSamples(ATTACK_SECONDS, sampleRate);
  const release = secondsToSamples(RELEASE_SECONDS, sampleRate);
  for (const span of spans) raise(env, span, attack, release);
  return env;
}

/** The bed in dB per sample: linear between points, held flat before the first and after the last. */
export function bedCurve(points: readonly BedPoint[], total: number, sampleRate: number) {
  const bed = new Float64Array(total);
  let segment = 0;
  for (let i = 0; i < total && points.length > 0; i++) {
    const seconds = i / sampleRate;
    while (segment < points.length - 1 && points[segment + 1]![0] <= seconds) segment++;
    bed[i] = interpolate(points[segment]!, points[segment + 1], seconds);
  }
  return bed;
}

function interpolate(from: BedPoint, to: BedPoint | undefined, seconds: number): number {
  if (!to || seconds <= from[0]) return from[1];
  return from[1] + ((to[1] - from[1]) * (seconds - from[0])) / (to[0] - from[0]);
}

export const musicGainDb = (bedDb: number, env: number): number => bedDb - env * (DUCK_DB + bedDb);

/** The music, ducked under `spans` and shaped by the bed, one array per channel. */
export function duckMusic(
  music: readonly Float32Array[],
  spans: readonly SampleSpan[],
  bed: readonly BedPoint[],
  sampleRate: number,
): Float32Array[] {
  const total = music[0]?.length ?? 0;
  const env = duckingEnvelope(spans, total, sampleRate);
  const levels = bedCurve(bed, total, sampleRate);
  const gain = env.map((e, i) => dbToGain(musicGainDb(levels[i]!, e)));
  const dip = peaking(DIP.frequency, DIP.q, DIP.gainDb, sampleRate);
  return music.map((channel) => {
    const dipped = applyBiquad(channel, dip);
    return channel.map((sample, i) => {
      const e = env[i]!;
      return ((1 - e) * sample + e * dipped[i]!) * gain[i]!;
    });
  });
}
