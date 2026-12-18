/**
 * Real ffmpeg for the media tests: synthetic inputs made with lavfi, and the decoded samples of
 * whatever the code under test wrote. These suites need `ffmpeg` and `ffprobe` on PATH, which CI
 * installs (`.github/scripts/install-ffmpeg.sh`); a missing binary fails the run, never skips it.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function ffmpeg(...args: string[]): Promise<string> {
  const { stderr } = await run("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args], {
    maxBuffer: 16 << 20,
  });
  return stderr;
}

export async function ffprobeJson(file: string, ...args: string[]): Promise<unknown> {
  const { stdout } = await run("ffprobe", ["-v", "error", ...args, "-of", "json", file]);
  return JSON.parse(stdout);
}

/** One channel per array, at 48 kHz. */
export async function decodeChannels(file: string, channels: number): Promise<Float32Array[]> {
  const { stdout } = await run(
    "ffmpeg",
    ["-v", "error", "-i", file, "-f", "f32le", "-ac", String(channels), "-ar", "48000", "-"],
    { encoding: "buffer", maxBuffer: 256 << 20 },
  );
  const interleaved = new Float32Array(
    stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength),
  );
  const frames = interleaved.length / channels;
  return Array.from({ length: channels }, (_, channel) => {
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) out[i] = interleaved[i * channels + channel]!;
    return out;
  });
}

/** The true peak `ebur128` measures over the whole file, in dBTP. */
export async function truePeakDb(file: string): Promise<number> {
  const { stderr } = await run(
    "ffmpeg",
    ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"],
    { maxBuffer: 64 << 20 },
  );
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const match = /True peak:\s+Peak:\s+(-?[\d.]+|-inf)/.exec(summary);
  if (!match?.[1]) throw new Error(`no true peak in ebur128 output: ${summary}`);
  return Number(match[1]);
}

/** Magnitude of one frequency in `samples` (Goertzel), as an amplitude in the signal's units. */
export function toneAmplitude(samples: Float32Array, frequency: number, sampleRate = 48_000) {
  const coefficient = 2 * Math.cos((2 * Math.PI * frequency) / sampleRate);
  let previous = 0;
  let beforePrevious = 0;
  for (const sample of samples) {
    const current = sample + coefficient * previous - beforePrevious;
    beforePrevious = previous;
    previous = current;
  }
  const power = previous ** 2 + beforePrevious ** 2 - coefficient * previous * beforePrevious;
  return (2 * Math.sqrt(Math.max(power, 0))) / samples.length;
}
