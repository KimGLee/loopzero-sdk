/**
 * Level measurement and gain helpers for offline processing. Windows are centered on the sample
 * they describe, because the whole signal is known in advance: an offline envelope has no reason
 * to lag behind what it measures.
 */

type Samples = ArrayLike<number>;

export const dbToGain = (db: number): number => 10 ** (db / 20);
export const gainToDb = (gain: number): number => 20 * Math.log10(gain);
export const secondsToSamples = (seconds: number, sampleRate: number): number =>
  Math.round(seconds * sampleRate);

export function rms(signal: Samples): number {
  let sum = 0;
  for (let i = 0; i < signal.length; i++) sum += signal[i]! ** 2;
  return signal.length === 0 ? 0 : Math.sqrt(sum / signal.length);
}

export function scale(signal: Float32Array, gain: number): Float32Array {
  return signal.map((sample) => sample * gain);
}

/** `signal` scaled so its RMS over its whole length is `targetDb` dBFS. */
export function normalizeRms(signal: Float32Array, targetDb: number): Float32Array {
  const level = rms(signal);
  if (level === 0) throw new RangeError("cannot normalize a silent signal");
  return scale(signal, dbToGain(targetDb) / level);
}

/** Mean of each `window` samples centered on every sample; edges average what they have. */
export function movingAverage(values: Samples, window: number): Float64Array {
  const prefix = new Float64Array(values.length + 1);
  for (let i = 0; i < values.length; i++) prefix[i + 1] = prefix[i]! + values[i]!;
  const behind = Math.floor(window / 2);
  const ahead = window - 1 - behind;
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const from = Math.max(0, i - behind);
    const to = Math.min(values.length, i + ahead + 1);
    out[i] = (prefix[to]! - prefix[from]!) / (to - from);
  }
  return out;
}

/** RMS over a centered window, as a linear level. */
export function movingRms(signal: Samples, window: number): Float64Array {
  const squares = new Float64Array(signal.length);
  for (let i = 0; i < signal.length; i++) squares[i] = signal[i]! ** 2;
  return movingAverage(squares, window).map((power) => Math.sqrt(Math.max(power, 0)));
}

/** Maximum over `[i - behind, i + ahead]` for every `i`, with a monotonic queue. */
export function slidingMax(values: Samples, behind: number, ahead: number): Float64Array {
  const out = new Float64Array(values.length);
  const queue = new Int32Array(values.length);
  let head = 0;
  let tail = 0;
  let next = 0;
  for (let i = 0; i < values.length; i++) {
    for (; next < values.length && next <= i + ahead; next++) {
      while (tail > head && values[queue[tail - 1]!]! <= values[next]!) tail--;
      queue[tail++] = next;
    }
    while (queue[head]! < i - behind) head++;
    out[i] = values[queue[head]!]!;
  }
  return out;
}

/** First-order lowpass with time constant `timeSamples`, starting from the first value. */
export function onePoleSmooth(values: Samples, timeSamples: number): Float64Array {
  const keep = Math.exp(-1 / timeSamples);
  const out = new Float64Array(values.length);
  let state = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    state = keep * state + (1 - keep) * values[i]!;
    out[i] = state;
  }
  return out;
}

/** Linear fade in over the first `fadeIn` samples and fade out over the last `fadeOut`. */
export function applyFades(signal: Float32Array, fadeIn: number, fadeOut: number): Float32Array {
  const out = Float32Array.from(signal);
  for (let i = 0; i < Math.min(fadeIn, out.length); i++) out[i] = out[i]! * (i / fadeIn);
  for (let k = 0; k < Math.min(fadeOut, out.length); k++) {
    const i = out.length - 1 - k;
    out[i] = out[i]! * (k / fadeOut);
  }
  return out;
}
