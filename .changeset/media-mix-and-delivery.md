---
"loopzero-sdk-tools": minor
---

New `loopzero-sdk-tools/media` entry with two ffmpeg-based building blocks for finished video.

`assembleDelivery` muxes a delivery MP4: the H.264 picture copied as it is, any number of audio tracks encoded to AAC 256 kb/s at 48 kHz stereo with exactly one marked default, optional mov_text subtitles that stay off until the viewer turns them on, chapters, a title and a comment. Each track carries the ISO 639-2 language and the name the caller gives it. The file is built in a temporary folder beside the output and only renamed into place once `probeDelivery` finds nothing wrong, so a failed run leaves no partial file. Failures throw `MediaDeliveryError` with a stable `code` and either the end of ffmpeg's stderr or the list of problems. `probeDelivery` returns that list on its own for any file, and `disableSubtitleTrack` clears the enabled flag that FFmpeg 6.1 leaves set on the subtitle track.

`mixNarration` mixes narration takes over a music bed into a stereo 48 kHz float WAV, with an optional voice stem. ffmpeg only decodes the inputs; the processing runs in TypeScript and gives byte-identical output for the same input. Each take goes through a high-pass filter, a four-band EQ, a de-esser and a leveler at fixed settings, then lands at its start time. The music is ducked under the voice with an optional level curve, a short seeded room is added to the voice (2.4% of the voice convolved with the unscaled noise burst, about 14 dB under the dry voice), and a look-ahead limiter holds the sum under -1.8 dBFS. Overlapping takes and takes that run past the end throw `NarrationMixError`.
