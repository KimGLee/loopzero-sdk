import { describe, expect, it } from "vitest";

import { applyBiquad, highPass, lowPass, peaking } from "../src/internal/dsp-biquad.js";
import {
  applyFades,
  dbToGain,
  gainToDb,
  movingAverage,
  normalizeRms,
  rms,
  slidingMax,
} from "../src/internal/dsp-envelope.js";
import { convolve } from "../src/internal/dsp-fft.js";
import { mulberry32 } from "../src/internal/dsp-random.js";
import { bedCurve, duckingEnvelope, musicGainDb } from "../src/internal/narration-ducking.js";
import { limitStereo } from "../src/internal/narration-limiter.js";
import { addRoom } from "../src/internal/narration-room.js";
import { placeTakes } from "../src/internal/narration-timeline.js";
import { deEss, processVoice } from "../src/internal/narration-voice.js";
import { NarrationMixError } from "../src/media-errors.js";

const RATE = 48_000;

function sine(frequency: number, seconds: number, amplitude = 0.5): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++)
    out[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / RATE);
  return out;
}

function noise(seconds: number, amplitude: number, seed = 1): Float32Array {
  const random = mulberry32(seed);
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) out[i] = amplitude * (random() * 2 - 1);
  return out;
}

/** Steady-state gain of `filtered` over `input`, in dB, skipping the first half (the transient). */
function steadyGainDb(input: Float32Array, filtered: Float32Array): number {
  const half = Math.floor(input.length / 2);
  return gainToDb(rms(filtered.subarray(half)) / rms(input.subarray(half)));
}

describe("biquads", () => {
  it("a peaking filter has its gain at its center frequency", () => {
    for (const [frequency, q, gain] of [
      [224, 0.86, 0.92],
      [530, 1.16, -0.87],
      [3160, 0.74, 1.07],
      [8900, 0.65, 0.67],
      [1960, 0.66, -2.1],
    ] as const) {
      const input = sine(frequency, 1);
      const out = applyBiquad(input, peaking(frequency, q, gain, RATE));
      expect(steadyGainDb(input, out)).toBeCloseTo(gain, 1);
    }
  });

  it("a Butterworth high-pass is 3 dB down at its cutoff and flat well above it", () => {
    const filter = highPass(78, RATE);
    const atCutoff = sine(78, 2);
    expect(steadyGainDb(atCutoff, applyBiquad(atCutoff, filter))).toBeCloseTo(-3.01, 1);
    const above = sine(2000, 1);
    expect(steadyGainDb(above, applyBiquad(above, filter))).toBeCloseTo(0, 2);
  });

  it("a Butterworth low-pass is 3 dB down at its cutoff and flat well below it", () => {
    const filter = lowPass(5300, RATE);
    const atCutoff = sine(5300, 1);
    expect(steadyGainDb(atCutoff, applyBiquad(atCutoff, filter))).toBeCloseTo(-3.01, 1);
    const below = sine(200, 1);
    expect(steadyGainDb(below, applyBiquad(below, filter))).toBeCloseTo(0, 2);
  });
});

describe("envelopes", () => {
  it("normalizes a signal to an RMS level in dBFS", () => {
    const out = normalizeRms(noise(1, 0.3), -20.3);
    expect(gainToDb(rms(out))).toBeCloseTo(-20.3, 6);
  });

  it("refuses to normalize silence", () => {
    expect(() => normalizeRms(new Float32Array(100), -20)).toThrow(RangeError);
  });

  it("averages over a centered window", () => {
    const step = Float64Array.from([0, 0, 0, 3, 3, 3]);
    expect(Array.from(movingAverage(step, 3))).toEqual([0, 0, 1, 2, 3, 3]);
  });

  it("takes the maximum over a window behind and ahead of each sample", () => {
    const spikes = Float64Array.from([0, 0, 5, 0, 0, 0, 0]);
    expect(Array.from(slidingMax(spikes, 1, 2))).toEqual([5, 5, 5, 5, 0, 0, 0]);
  });

  it("fades in and out linearly", () => {
    const out = applyFades(new Float32Array(10).fill(1), 2, 4);
    expect(Array.from(out)).toEqual([0, 0.5, 1, 1, 1, 1, 0.75, 0.5, 0.25, 0]);
  });
});

describe("convolution", () => {
  it("matches the direct sum", () => {
    const signal = noise(0.05, 1, 3);
    const kernel = noise(0.01, 1, 4);
    const fast = convolve(signal, kernel);
    expect(fast.length).toBe(signal.length + kernel.length - 1);
    for (const n of [0, 17, 480, 1999, fast.length - 1]) {
      let direct = 0;
      for (let k = 0; k < kernel.length; k++) {
        const at = n - k;
        if (at >= 0 && at < signal.length) direct += signal[at]! * kernel[k]!;
      }
      expect(fast[n]).toBeCloseTo(direct, 3);
    }
  });
});

describe("mulberry32", () => {
  it("repeats its sequence for a seed and stays within [0, 1)", () => {
    const a = mulberry32(188);
    const b = mulberry32(188);
    const values = Array.from({ length: 1000 }, () => a());
    expect(values).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(values.every((value) => value >= 0 && value < 1)).toBe(true);
    expect(mulberry32(189)()).not.toBe(values[0]);
  });
});

describe("voice chain", () => {
  it("delivers a take at -19.10 dBFS RMS before its own gain", () => {
    const take = sine(440, 2, 0.05);
    expect(gainToDb(rms(processVoice(take, 0, RATE)))).toBeCloseTo(-19.1, 1);
    expect(gainToDb(rms(processVoice(take, -6, RATE)))).toBeCloseTo(-25.1, 1);
  });

  it("narrows the distance between a loud and a quiet passage", () => {
    const take = new Float32Array([...sine(440, 1, 0.02), ...sine(440, 1, 0.4)]);
    const out = processVoice(take, 0, RATE);
    const before = gainToDb(
      rms(take.subarray(RATE + 4800)) / rms(take.subarray(4800, RATE - 4800)),
    );
    const after = gainToDb(rms(out.subarray(RATE + 4800)) / rms(out.subarray(4800, RATE - 4800)));
    expect(before).toBeCloseTo(26, 0);
    // The take is normalized first, so the leveler only ever meets the loud passage a few dB over
    // its threshold: 47% of that excess is the whole of the narrowing.
    expect(after).toBeLessThan(before - 1);
  });

  it("the de-esser cuts a loud sibilant band and leaves low and quiet content alone", () => {
    const low = sine(500, 1, 0.5);
    expect(steadyGainDb(low, deEss(low, RATE))).toBeCloseTo(0, 2);
    const quietHigh = sine(9000, 1, 0.01);
    expect(steadyGainDb(quietHigh, deEss(quietHigh, RATE))).toBeCloseTo(0, 2);
    const loudHigh = sine(9000, 1, 0.5);
    const cut = steadyGainDb(loudHigh, deEss(loudHigh, RATE));
    expect(cut).toBeLessThan(-2);
    expect(cut).toBeGreaterThan(-6);
  });
});

describe("ducking", () => {
  it("rises over 385 ms to full at the voice and falls over 710 ms after it", () => {
    const env = duckingEnvelope([{ start: RATE, end: 2 * RATE }], 4 * RATE, RATE);
    const at = (seconds: number) => env[Math.round(seconds * RATE)]!;
    expect(at(1 - 0.386)).toBe(0);
    expect(at(1 - 0.385 / 2)).toBeCloseTo(0.5, 2);
    expect(at(1)).toBe(1);
    expect(at(1.5)).toBe(1);
    expect(at(2 + 0.355)).toBeCloseTo(0.5, 2);
    expect(at(2 + 0.72)).toBe(0);
  });

  it("takes the larger envelope where two overlap", () => {
    const env = duckingEnvelope(
      [
        { start: RATE, end: RATE + 100 },
        { start: RATE + 0.5 * RATE, end: 2 * RATE },
      ],
      3 * RATE,
      RATE,
    );
    expect(Math.min(...env.subarray(RATE, 2 * RATE))).toBeGreaterThan(0.4);
  });

  it("interpolates the bed linearly and holds its ends", () => {
    const bed = bedCurve(
      [
        [1, 0],
        [3, -6],
      ],
      5 * RATE,
      RATE,
    );
    expect(bed[0]).toBe(0);
    expect(bed[2 * RATE]).toBeCloseTo(-3, 6);
    expect(bed[4 * RATE]).toBe(-6);
  });

  it("ducks the music to -12.8 dB at full envelope whatever the bed", () => {
    expect(musicGainDb(0, 1)).toBeCloseTo(-12.8, 9);
    expect(musicGainDb(-6, 1)).toBeCloseTo(-12.8, 9);
    expect(musicGainDb(-6, 0)).toBe(-6);
  });
});

describe("room", () => {
  // The voice is a second of seeded white noise, so the measured ratio depends on the burst alone.
  const voiceNoise = () => {
    const random = mulberry32(7);
    return Float32Array.from({ length: 48_000 }, () => random() * 2 - 1);
  };
  const roomDb = (dry: Float32Array, wet: Float32Array) => {
    let room = 0;
    let voice = 0;
    for (let i = 0; i < dry.length; i++) {
      room += (wet[i]! - dry[i]!) ** 2;
      voice += dry[i]! ** 2;
    }
    return 10 * Math.log10(room / voice);
  };

  it("adds 2.4% of the voice convolved with the raw burst, about 14 dB under the dry voice", () => {
    const voice = voiceNoise();

    const [left, right] = addRoom(voice, 48_000);

    expect(roomDb(voice, left)).toBeGreaterThan(-17);
    expect(roomDb(voice, left)).toBeLessThan(-11);
    expect(roomDb(voice, right)).toBeGreaterThan(-17);
    expect(roomDb(voice, right)).toBeLessThan(-11);
  });

  it("starts the room 16 ms after the voice", () => {
    const voice = new Float32Array(48_000);
    voice[0] = 1;

    const [left] = addRoom(voice, 48_000);

    expect(left.slice(1, 768).every((sample) => sample === 0)).toBe(true);
    expect(left.slice(768, 2_000).some((sample) => sample !== 0)).toBe(true);
  });
});

describe("limiter", () => {
  it("keeps every sample under the -1.8 dBFS ceiling", () => {
    const left = sine(220, 1, 0.9);
    const right = sine(330, 1, 0.5);
    left[24_000] = 2;
    right[30_000] = -3;
    const [outLeft, outRight] = limitStereo([left, right], RATE);
    const ceiling = dbToGain(-1.8);
    for (const channel of [outLeft!, outRight!]) {
      expect(Math.max(...channel.map(Math.abs))).toBeLessThanOrEqual(ceiling + 1e-6);
    }
  });

  it("leaves a signal under the ceiling untouched", () => {
    const quiet = sine(220, 0.5, 0.1);
    const [out] = limitStereo([quiet, quiet], RATE);
    expect(Array.from(out!)).toEqual(Array.from(quiet));
  });
});

describe("take placement", () => {
  it("places each take at its rounded start", () => {
    expect(placeTakes([0.5, 2], [1000, 2000], 4 * RATE, RATE)).toEqual([
      { start: 24_000, end: 25_000 },
      { start: 96_000, end: 98_000 },
    ]);
  });

  it("refuses a take that overlaps the one before it", () => {
    const place = () => placeTakes([0, 0.01], [RATE, 100], 4 * RATE, RATE);
    expect(place).toThrow(NarrationMixError);
    expect(place).toThrow(expect.objectContaining({ code: "take_overlap" }));
  });

  it("refuses a take that runs past the end of the film", () => {
    expect(() => placeTakes([3.5], [RATE], 4 * RATE, RATE)).toThrow(
      expect.objectContaining({ code: "take_past_end" }),
    );
  });
});
