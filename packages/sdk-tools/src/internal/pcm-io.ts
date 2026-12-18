/**
 * PCM in and out of the narration mix: any file ffmpeg can read, decoded to 32-bit float at a
 * fixed rate and channel count, and a plain IEEE-float WAV written back without timestamps, so
 * the same samples always give the same bytes.
 */
import { NarrationMixError } from "../media-errors.js";
import { MediaProcessError, runMediaProcess } from "./media-process.js";

const WAV_HEADER_BYTES = 44;
const IEEE_FLOAT_FORMAT = 3;
const BYTES_PER_SAMPLE = 4;

function deinterleave(interleaved: Float32Array, channels: number): Float32Array[] {
  const frames = Math.floor(interleaved.length / channels);
  return Array.from({ length: channels }, (_, channel) => {
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) out[i] = interleaved[i * channels + channel]!;
    return out;
  });
}

/** One array per channel, resampled by ffmpeg to `sampleRate` and mixed to `channels`. */
export async function decodePcm(
  file: string,
  channels: number,
  sampleRate: number,
): Promise<Float32Array[]> {
  const args = [
    "-v",
    "error",
    "-nostdin",
    "-i",
    file,
    "-f",
    "f32le",
    "-acodec",
    "pcm_f32le",
    "-ac",
    String(channels),
    "-ar",
    String(sampleRate),
    "-",
  ];
  try {
    const bytes = await runMediaProcess("ffmpeg", args);
    const copy = new Uint8Array(bytes.byteLength - (bytes.byteLength % BYTES_PER_SAMPLE));
    copy.set(bytes.subarray(0, copy.length));
    return deinterleave(new Float32Array(copy.buffer), channels);
  } catch (error) {
    if (!(error instanceof MediaProcessError)) throw error;
    throw new NarrationMixError(
      "decode_failed",
      `ffmpeg could not decode ${file}: ${error.stderr}`,
      {
        stderr: error.stderr,
      },
      { cause: error },
    );
  }
}

/** A WAVE_FORMAT_IEEE_FLOAT file holding `channels`, which must all have the same length. */
export function encodeFloatWav(channels: readonly Float32Array[], sampleRate: number): Buffer {
  const frames = channels[0]?.length ?? 0;
  const dataBytes = frames * channels.length * BYTES_PER_SAMPLE;
  const wav = Buffer.alloc(WAV_HEADER_BYTES + dataBytes);
  wav.write("RIFF", 0, "latin1");
  wav.writeUInt32LE(WAV_HEADER_BYTES - 8 + dataBytes, 4);
  wav.write("WAVEfmt ", 8, "latin1");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(IEEE_FLOAT_FORMAT, 20);
  wav.writeUInt16LE(channels.length, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * channels.length * BYTES_PER_SAMPLE, 28);
  wav.writeUInt16LE(channels.length * BYTES_PER_SAMPLE, 32);
  wav.writeUInt16LE(8 * BYTES_PER_SAMPLE, 34);
  wav.write("data", 36, "latin1");
  wav.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frames; i++) {
    channels.forEach((channel, c) => {
      wav.writeFloatLE(
        channel[i]!,
        WAV_HEADER_BYTES + (i * channels.length + c) * BYTES_PER_SAMPLE,
      );
    });
  }
  return wav;
}
