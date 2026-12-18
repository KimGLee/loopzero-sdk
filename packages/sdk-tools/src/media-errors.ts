/**
 * Typed failures of `loopzero-sdk-tools/media`. Each carries a stable `code` a caller can branch
 * on, and the evidence behind it in `detail`: ffmpeg's stderr tail or the list of problems the
 * probe found.
 */

export type MediaDeliveryErrorCode =
  /** The options were refused before ffmpeg ran. */
  | "invalid_input"
  /** ffmpeg or ffprobe exited with an error; `detail.stderr` holds the end of its output. */
  | "ffmpeg_failed"
  /** The assembled file did not match its expectation; `detail.problems` lists how. */
  | "delivery_invalid"
  /** `disableSubtitleTrack` found no subtitle track in the file. */
  | "subtitle_track_missing";

export interface MediaFailureDetail {
  readonly stderr?: string;
  readonly problems?: readonly string[];
}

/** What both media errors share: a stable `code` and its evidence. */
export class MediaFailure<Code extends string> extends Error {
  constructor(
    readonly code: Code,
    message: string,
    readonly detail: MediaFailureDetail = {},
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export class MediaDeliveryError extends MediaFailure<MediaDeliveryErrorCode> {
  override readonly name = "MediaDeliveryError";
}

export type NarrationMixErrorCode =
  /** The options were refused before any file was decoded. */
  | "invalid_input"
  /** ffmpeg could not decode an input; `detail.stderr` holds the end of its output. */
  | "decode_failed"
  /** A take starts before the previous one ends. */
  | "take_overlap"
  /** A take runs past the duration of the film. */
  | "take_past_end"
  /** A take decodes to silence, so it has no level to normalize. */
  | "silent_take";

export class NarrationMixError extends MediaFailure<NarrationMixErrorCode> {
  override readonly name = "NarrationMixError";
}
