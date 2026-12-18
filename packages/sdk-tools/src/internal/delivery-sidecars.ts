/** The text files ffmpeg reads beside the media: SubRip subtitles and FFMETADATA1 chapters. */

export interface TimedText {
  readonly start: number;
  readonly end: number;
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

function srtTime(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const hours = pad(Math.floor(ms / 3_600_000));
  const minutes = pad(Math.floor(ms / 60_000) % 60);
  return `${hours}:${minutes}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}

export function toSrt(cues: readonly (TimedText & { readonly text: string })[]): string {
  return cues
    .map((cue, i) => `${i + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}\n`)
    .join("\n");
}

/** FFMETADATA1 treats `=`, `;`, `#`, `\` and newlines as syntax; each is escaped with `\`. */
const metadataValue = (text: string) => text.replace(/[=;#\\\n]/g, (c) => `\\${c}`);

/** Chapters in FFMETADATA1, timed in milliseconds. */
export function ffmetadataChapters(chapters: readonly (TimedText & { readonly title: string })[]) {
  const blocks = chapters.flatMap((chapter) => [
    "",
    "[CHAPTER]",
    "TIMEBASE=1/1000",
    `START=${Math.round(chapter.start * 1000)}`,
    `END=${Math.round(chapter.end * 1000)}`,
    `title=${metadataValue(chapter.title)}`,
  ]);
  return [";FFMETADATA1", ...blocks, ""].join("\n");
}
