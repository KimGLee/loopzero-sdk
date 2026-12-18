/**
 * Linear convolution by overlap-add over a radix-2 FFT. A direct sum of a 90 second signal with a
 * 143 ms kernel is about 3e10 multiplications; this is a few hundred FFTs of 16384 points.
 */

interface Spectrum {
  re: Float64Array;
  im: Float64Array;
}

function bitReverse(spectrum: Spectrum): void {
  const { re, im } = spectrum;
  for (let i = 1, j = 0; i < re.length; i++) {
    let bit = re.length >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
}

/** cos and sin of `-2 pi j / size` for `j < size / 2`, the forward twiddles. */
function twiddles(size: number): Spectrum {
  const re = new Float64Array(size / 2);
  const im = new Float64Array(size / 2);
  for (let j = 0; j < size / 2; j++) {
    re[j] = Math.cos((-2 * Math.PI * j) / size);
    im[j] = Math.sin((-2 * Math.PI * j) / size);
  }
  return { re, im };
}

function butterflies(spectrum: Spectrum, half: number, table: Spectrum, sign: number): void {
  const { re, im } = spectrum;
  const stride = re.length / (2 * half);
  for (let start = 0; start < re.length; start += 2 * half) {
    for (let k = 0; k < half; k++) {
      const wr = table.re[k * stride]!;
      const wi = -sign * table.im[k * stride]!;
      const a = start + k;
      const b = a + half;
      const tr = re[b]! * wr - im[b]! * wi;
      const ti = re[b]! * wi + im[b]! * wr;
      re[b] = re[a]! - tr;
      im[b] = im[a]! - ti;
      re[a] = re[a]! + tr;
      im[a] = im[a]! + ti;
    }
  }
}

/** In place; `sign` -1 is the forward transform, +1 the unscaled inverse. */
function fft(spectrum: Spectrum, table: Spectrum, sign: number): void {
  bitReverse(spectrum);
  for (let half = 1; half < spectrum.re.length; half *= 2) {
    butterflies(spectrum, half, table, sign);
  }
}

function transform(samples: ArrayLike<number>, table: Spectrum): Spectrum {
  const size = 2 * table.re.length;
  const spectrum = { re: new Float64Array(size), im: new Float64Array(size) };
  spectrum.re.set(samples);
  fft(spectrum, table, -1);
  return spectrum;
}

function multiply(a: Spectrum, b: Spectrum): void {
  for (let i = 0; i < a.re.length; i++) {
    const re = a.re[i]! * b.re[i]! - a.im[i]! * b.im[i]!;
    a.im[i] = a.re[i]! * b.im[i]! + a.im[i]! * b.re[i]!;
    a.re[i] = re;
  }
}

function isSilent(block: Float32Array): boolean {
  return block.every((sample) => sample === 0);
}

/** `signal` convolved with `kernel`: `signal.length + kernel.length - 1` samples. */
export function convolve(signal: Float32Array, kernel: Float32Array): Float32Array {
  let size = 1;
  while (size < 2 * kernel.length) size *= 2;
  const block = size - kernel.length + 1;
  const table = twiddles(size);
  const kernelSpectrum = transform(kernel, table);
  const out = new Float64Array(signal.length + kernel.length - 1);
  for (let start = 0; start < signal.length; start += block) {
    const piece = signal.subarray(start, start + block);
    if (isSilent(piece)) continue;
    const spectrum = transform(piece, table);
    multiply(spectrum, kernelSpectrum);
    fft(spectrum, table, 1);
    const end = Math.min(size, out.length - start);
    for (let i = 0; i < end; i++) out[start + i] = out[start + i]! + spectrum.re[i]! / size;
  }
  return Float32Array.from(out);
}
