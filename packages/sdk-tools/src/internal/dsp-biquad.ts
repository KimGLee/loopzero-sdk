/**
 * Second-order IIR sections from Robert Bristow-Johnson's Audio EQ Cookbook, normalized so that
 * `a0` is 1, run in double precision as transposed direct form II.
 */

export interface BiquadCoefficients {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
}

/** Q of a second-order Butterworth section: maximally flat pass band. */
const BUTTERWORTH_Q = Math.SQRT1_2;

function normalize(b: readonly number[], a: readonly number[]): BiquadCoefficients {
  const a0 = a[0]!;
  return { b0: b[0]! / a0, b1: b[1]! / a0, b2: b[2]! / a0, a1: a[1]! / a0, a2: a[2]! / a0 };
}

function angle(frequency: number, q: number, sampleRate: number) {
  const w0 = (2 * Math.PI * frequency) / sampleRate;
  return { cos: Math.cos(w0), alpha: Math.sin(w0) / (2 * q) };
}

export function highPass(frequency: number, sampleRate: number, q = BUTTERWORTH_Q) {
  const { cos, alpha } = angle(frequency, q, sampleRate);
  return normalize([(1 + cos) / 2, -(1 + cos), (1 + cos) / 2], [1 + alpha, -2 * cos, 1 - alpha]);
}

export function lowPass(frequency: number, sampleRate: number, q = BUTTERWORTH_Q) {
  const { cos, alpha } = angle(frequency, q, sampleRate);
  return normalize([(1 - cos) / 2, 1 - cos, (1 - cos) / 2], [1 + alpha, -2 * cos, 1 - alpha]);
}

/** A bell boosting or cutting `gainDb` at `frequency`. */
export function peaking(frequency: number, q: number, gainDb: number, sampleRate: number) {
  const { cos, alpha } = angle(frequency, q, sampleRate);
  const a = 10 ** (gainDb / 40);
  return normalize(
    [1 + alpha * a, -2 * cos, 1 - alpha * a],
    [1 + alpha / a, -2 * cos, 1 - alpha / a],
  );
}

export function applyBiquad(input: Float32Array, c: BiquadCoefficients): Float32Array {
  const out = new Float32Array(input.length);
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i]!;
    const y = c.b0 * x + z1;
    z1 = c.b1 * x - c.a1 * y + z2;
    z2 = c.b2 * x - c.a2 * y;
    out[i] = y;
  }
  return out;
}

export function applyBiquads(
  input: Float32Array,
  chain: readonly BiquadCoefficients[],
): Float32Array {
  return chain.reduce((signal, section) => applyBiquad(signal, section), input);
}
