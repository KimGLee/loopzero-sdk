/** Where each take lands in the film, in samples, refusing overlaps and overruns. */
import { NarrationMixError } from "../media-errors.js";
import { secondsToSamples } from "./dsp-envelope.js";

/** A run of samples, `end` exclusive. */
export interface SampleSpan {
  readonly start: number;
  readonly end: number;
}

export function placeTakes(
  starts: readonly number[],
  lengths: readonly number[],
  total: number,
  sampleRate: number,
): SampleSpan[] {
  const spans: SampleSpan[] = [];
  starts.forEach((seconds, i) => {
    const start = secondsToSamples(seconds, sampleRate);
    const span = { start, end: start + lengths[i]! };
    const previous = spans.at(-1);
    if (previous && span.start < previous.end) {
      throw new NarrationMixError(
        "take_overlap",
        `take ${i} starts at ${seconds} s, before take ${i - 1} ends at ${previous.end / sampleRate} s`,
      );
    }
    if (span.end > total) {
      throw new NarrationMixError(
        "take_past_end",
        `take ${i} ends at ${span.end / sampleRate} s, past the end of the film at ${total / sampleRate} s`,
      );
    }
    spans.push(span);
  });
  return spans;
}
