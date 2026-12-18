/**
 * The MP4 muxer marks every track enabled, so a player shows the subtitles even when their
 * disposition says otherwise (FFmpeg 6.1 still does, and ffprobe then reports `default=1` even
 * after `-disposition:s:0 0`). This clears the enabled bit in the `tkhd` of every subtitle track
 * and leaves every other byte of the file as it is.
 */
import { type FileHandle, open } from "node:fs/promises";

import { MediaDeliveryError } from "./media-errors.js";

interface Box {
  readonly type: string;
  /** Offset of the box's payload, after its header. */
  readonly body: number;
  readonly end: number;
}

const SUBTITLE_HANDLERS = new Set(["sbtl", "subt", "text"]);
/** Bit 0 of the `tkhd` flags is "track enabled"; "in movie" and "in preview" stay as they are. */
const TRACK_ENABLED = 1;

async function read(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  await handle.read(buffer, 0, length, position);
  return buffer;
}

/** A box's total length from its header: 32-bit, 64-bit (`size == 1`) or "to the end" (`0`). */
function boxLength(head: Buffer, at: number, to: number): { length: number; header: number } {
  const size = head.readUInt32BE(0);
  if (size === 1) return { length: Number(head.readBigUInt64BE(8)), header: 16 };
  if (size === 0) return { length: to - at, header: 8 };
  return { length: size, header: 8 };
}

async function children(handle: FileHandle, from: number, to: number): Promise<Box[]> {
  const boxes: Box[] = [];
  for (let at = from; at + 8 <= to; ) {
    const head = await read(handle, at, 16);
    const { length, header } = boxLength(head, at, to);
    if (length < header || at + length > to) break;
    boxes.push({ type: head.toString("latin1", 4, 8), body: at + header, end: at + length });
    at += length;
  }
  return boxes;
}

async function child(handle: FileHandle, parent: Box, type: string): Promise<Box | undefined> {
  return (await children(handle, parent.body, parent.end)).find((box) => box.type === type);
}

async function isSubtitleTrack(handle: FileHandle, trak: Box): Promise<boolean> {
  const mdia = await child(handle, trak, "mdia");
  const hdlr = mdia && (await child(handle, mdia, "hdlr"));
  if (!hdlr) return false;
  // hdlr payload: version and flags (4 bytes), pre_defined (4), then the handler type.
  return SUBTITLE_HANDLERS.has((await read(handle, hdlr.body + 8, 4)).toString("latin1"));
}

async function disableTrack(handle: FileHandle, trak: Box): Promise<boolean> {
  const tkhd = await child(handle, trak, "tkhd");
  if (!tkhd || !(await isSubtitleTrack(handle, trak))) return false;
  // tkhd payload: version (1 byte), then 24 bits of flags; the low byte holds "enabled".
  const flagsAt = tkhd.body + 3;
  const [flags = 0] = await read(handle, flagsAt, 1);
  await handle.write(Buffer.from([flags & ~TRACK_ENABLED]), 0, 1, flagsAt);
  return true;
}

/** Clears the enabled flag of each subtitle track in `file`, in place. */
export async function disableSubtitleTrack(file: string): Promise<void> {
  const handle = await open(file, "r+");
  try {
    const { size } = await handle.stat();
    let disabled = 0;
    for (const moov of (await children(handle, 0, size)).filter((box) => box.type === "moov")) {
      for (const trak of await children(handle, moov.body, moov.end)) {
        if (trak.type === "trak" && (await disableTrack(handle, trak))) disabled++;
      }
    }
    if (disabled === 0) {
      throw new MediaDeliveryError("subtitle_track_missing", `${file} has no subtitle track`);
    }
  } finally {
    await handle.close();
  }
}
