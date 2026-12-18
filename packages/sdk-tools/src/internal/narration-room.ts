/**
 * A small room under the voice: per channel, 2.4% of the voice convolved with a 143 ms noise
 * burst, band-passed to 290 to 5300 Hz and decaying as exp(-36 t), added 16 ms late. The burst
 * comes from mulberry32 seeded with 188, left channel first, so the two channels differ and every
 * run is the same.
 *
 * Each burst is scaled to unit energy before use. The 2.4% is therefore the level of the room
 * relative to the dry voice (about -32 dB), independent of how loud the raw noise happened to be.
 */
import { applyBiquads, highPass, lowPass } from "./dsp-biquad.js";
import { scale, secondsToSamples } from "./dsp-envelope.js";
import { convolve } from "./dsp-fft.js";
import { mulberry32 } from "./dsp-random.js";

const ROOM_SHARE = 0.024;
const BURST_SECONDS = 0.143;
const PREDELAY_SECONDS = 0.016;
const DECAY_PER_SECOND = 36;
const LOW_HZ = 290;
const HIGH_HZ = 5300;
const SEED = 188;

function burst(random: () => number, sampleRate: number): Float32Array {
  const noise = Float32Array.from(
    { length: secondsToSamples(BURST_SECONDS, sampleRate) },
    () => random() * 2 - 1,
  );
  const band = applyBiquads(noise, [highPass(LOW_HZ, sampleRate), lowPass(HIGH_HZ, sampleRate)]);
  const shaped = band.map((sample, i) => sample * Math.exp((-DECAY_PER_SECOND * i) / sampleRate));
  const energy = Math.sqrt(shaped.reduce((sum, sample) => sum + sample * sample, 0));
  return scale(shaped, 1 / energy);
}

/** The voice with its room, once per channel: `[left, right]`, as long as `voice`. */
export function addRoom(voice: Float32Array, sampleRate: number): [Float32Array, Float32Array] {
  const random = mulberry32(SEED);
  const predelay = secondsToSamples(PREDELAY_SECONDS, sampleRate);
  const withRoom = (impulse: Float32Array) => {
    const wet = convolve(voice, impulse);
    const out = Float32Array.from(voice);
    for (let i = predelay; i < out.length; i++) out[i] = out[i]! + ROOM_SHARE * wet[i - predelay]!;
    return out;
  };
  const left = burst(random, sampleRate);
  const right = burst(random, sampleRate);
  return [withRoom(left), withRoom(right)];
}
