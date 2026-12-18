/**
 * The final stereo-linked limiter, offline and look-ahead. How each step of its specification is
 * read, since a few words carry a lot:
 *
 * - "peak = max of 14 ms and 45 ms (tail) windows": the peak at a sample is the largest absolute
 *   value of either channel from 45 ms before it (the tail, which holds the reduction after a
 *   peak passes) to 14 ms after it (the look-ahead, which starts the reduction before it).
 * - "gain reduction over the -1.8 dBFS ceiling smoothed 8 ms": the reduction in dB that brings
 *   that peak to the ceiling, averaged over a centered 8 ms window. A centered average stays
 *   inside the 59 ms the peak window covers, so every sample's average is at least the reduction
 *   its own peak needs, and no sample can pass the ceiling. A causal one-pole smoother would not
 *   give that guarantee on a fast transient.
 * - "held by an 86 ms average times 0.82": the applied reduction never falls below 82% of its own
 *   86 ms centered average, which slows the release after a cluster of peaks instead of letting
 *   the gain pump back up between them.
 */
import { dbToGain, gainToDb, movingAverage, secondsToSamples, slidingMax } from "./dsp-envelope.js";

const CEILING_DB = -1.8;
const LOOK_AHEAD_SECONDS = 0.014;
const TAIL_SECONDS = 0.045;
const SMOOTH_SECONDS = 0.008;
const HOLD_SECONDS = 0.086;
const HOLD_SHARE = 0.82;

function linkedPeak(channels: readonly Float32Array[]): Float64Array {
  const peak = new Float64Array(channels[0]?.length ?? 0);
  for (const channel of channels) {
    for (let i = 0; i < peak.length; i++) peak[i] = Math.max(peak[i]!, Math.abs(channel[i]!));
  }
  return peak;
}

export function limitStereo(channels: readonly Float32Array[], sampleRate: number): Float32Array[] {
  const seconds = (s: number) => secondsToSamples(s, sampleRate);
  const peak = slidingMax(linkedPeak(channels), seconds(TAIL_SECONDS), seconds(LOOK_AHEAD_SECONDS));
  const reduction = peak.map((p) => Math.max(0, gainToDb(p) - CEILING_DB));
  const smoothed = movingAverage(reduction, seconds(SMOOTH_SECONDS));
  const held = movingAverage(smoothed, seconds(HOLD_SECONDS));
  const gain = smoothed.map((r, i) => dbToGain(-Math.max(r, HOLD_SHARE * held[i]!)));
  return channels.map((channel) => channel.map((sample, i) => sample * gain[i]!));
}
