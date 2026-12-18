/**
 * The voice chain applied to each narration take, in order: high-pass, a four-band bell EQ, RMS
 * to -20.3 dBFS, a split-band de-esser, a slow leveler, RMS to -19.10 dBFS, short fades and the
 * take's own gain.
 */
import { applyBiquad, applyBiquads, highPass, peaking } from "./dsp-biquad.js";
import {
  applyFades,
  dbToGain,
  gainToDb,
  movingRms,
  normalizeRms,
  onePoleSmooth,
  scale,
  secondsToSamples,
} from "./dsp-envelope.js";

const HIGH_PASS_HZ = 78;
/** Bells as [frequency Hz, Q, gain dB]. */
const BELLS: readonly (readonly [number, number, number])[] = [
  [224, 0.86, 0.92],
  [530, 1.16, -0.87],
  [3160, 0.74, 1.07],
  [8900, 0.65, 0.67],
];
const FIRST_RMS_DB = -20.3;
const FINAL_RMS_DB = -19.1;
const FADE_IN_SECONDS = 0.003;
const FADE_OUT_SECONDS = 0.006;
const DE_ESSER_BAND_HZ = 5150;

/** A downward gain: `share` of the level's excess over `thresholdDb`, capped at `maxDb`. */
interface Reduction {
  readonly windowSeconds: number;
  readonly thresholdDb: number;
  readonly share: number;
  readonly maxDb: number;
  readonly smoothSeconds: number;
}

const DE_ESSER: Reduction = {
  windowSeconds: 0.012,
  thresholdDb: -26,
  share: 0.52,
  maxDb: 4.5,
  smoothSeconds: 0.015,
};

const LEVELER: Reduction = {
  windowSeconds: 0.058,
  thresholdDb: -21,
  share: 0.47,
  maxDb: 6.3,
  smoothSeconds: 0.056,
};

/** Linear gain per sample from the RMS of `detector`, smoothed by a one-pole filter. */
function reductionGain(detector: Float32Array, reduction: Reduction, sampleRate: number) {
  const level = movingRms(detector, secondsToSamples(reduction.windowSeconds, sampleRate));
  const target = level.map((rms) => {
    const excess = gainToDb(rms) - reduction.thresholdDb;
    return excess > 0 ? dbToGain(-Math.min(reduction.maxDb, reduction.share * excess)) : 1;
  });
  return onePoleSmooth(target, secondsToSamples(reduction.smoothSeconds, sampleRate));
}

/**
 * Turns down the band above 5150 Hz where it is loud: the band is split off with a Butterworth
 * high-pass, and only the share of it the gain removes is subtracted from the full signal.
 */
export function deEss(signal: Float32Array, sampleRate: number): Float32Array {
  const band = applyBiquad(signal, highPass(DE_ESSER_BAND_HZ, sampleRate));
  const gain = reductionGain(band, DE_ESSER, sampleRate);
  return signal.map((sample, i) => sample - (1 - gain[i]!) * band[i]!);
}

function level(signal: Float32Array, sampleRate: number): Float32Array {
  const gain = reductionGain(signal, LEVELER, sampleRate);
  return signal.map((sample, i) => sample * gain[i]!);
}

/** The finished take, at 48 kHz in and out. Throws RangeError when the take is silent. */
export function processVoice(take: Float32Array, gainDb: number, sampleRate: number) {
  const filters = [
    highPass(HIGH_PASS_HZ, sampleRate),
    ...BELLS.map(([frequency, q, gain]) => peaking(frequency, q, gain, sampleRate)),
  ];
  const equalized = normalizeRms(applyBiquads(take, filters), FIRST_RMS_DB);
  const leveled = normalizeRms(level(deEss(equalized, sampleRate), sampleRate), FINAL_RMS_DB);
  const faded = applyFades(
    leveled,
    secondsToSamples(FADE_IN_SECONDS, sampleRate),
    secondsToSamples(FADE_OUT_SECONDS, sampleRate),
  );
  return scale(faded, dbToGain(gainDb));
}
