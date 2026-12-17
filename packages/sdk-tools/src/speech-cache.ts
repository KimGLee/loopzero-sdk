/**
 * Where speech that was already paid for is kept, so the same text in the same voice is never
 * bought twice. The store is a port: one in memory, one in a directory, or the app's own.
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { SpokenWord } from "./timed-speech.js";

/** One cached speech, or any other clip worth keeping (a music track has no words). */
export interface SpeechCacheEntry {
  readonly audio: Uint8Array;
  readonly mimeType: string;
  readonly words?: readonly SpokenWord[];
  readonly durationSeconds?: number;
}

/** Where to keep entries. `get` answers `undefined` for a key never put; `put` overwrites. */
export interface SpeechCacheStore {
  get(key: string): Promise<SpeechCacheEntry | undefined>;
  put(key: string, entry: SpeechCacheEntry): Promise<void>;
}

/**
 * The sha256 hex digest of the parts. The caller passes everything the audio depends on (model,
 * voice, voice settings, then the text). The parts are hashed as a JSON array, so a line break
 * inside a part never reads as the boundary between two parts.
 */
export function speechCacheKey(...parts: readonly (string | number)[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** A store in this process's memory, lost when it exits. */
export function createMemorySpeechCache(): SpeechCacheStore {
  const entries = new Map<string, SpeechCacheEntry>();
  return {
    async get(key) {
      return entries.get(key);
    },
    async put(key, entry) {
      entries.set(key, { ...entry, audio: entry.audio.slice() });
    },
  };
}

/** A key becomes a file name, so it may not hold a separator or a dot segment. */
function requireFileKey(key: string): string {
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(key)) {
    throw new TypeError(
      `createFileSpeechCache: key must be 1 to 128 letters, digits, "_" or "-", got ${JSON.stringify(key)}`,
    );
  }
  return key;
}

const isMissing = (err: unknown): boolean => (err as { code?: unknown }).code === "ENOENT";

/** The metadata file of an entry: everything but the audio. */
interface EntryMetadata {
  mimeType: string;
  words?: readonly SpokenWord[];
  durationSeconds?: number;
}

/**
 * A store in `dir`, created on the first `put`: `<key>.bin` holds the audio and `<key>.json` the
 * rest. Each file is written under a temporary name and renamed, the audio first, so a reader
 * never sees half a file and an entry whose metadata exists has its audio. Two processes speaking
 * the same text at once both pay and the last rename wins; the entry stays whole either way.
 */
export function createFileSpeechCache(dir: string): SpeechCacheStore {
  if (typeof dir !== "string" || dir.trim() === "") {
    throw new TypeError("createFileSpeechCache: dir must be a non-empty path");
  }
  const writeAtomically = async (file: string, data: Uint8Array | string) => {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, data);
      await rename(temporary, file);
    } catch (err) {
      await rm(temporary, { force: true });
      throw err;
    }
  };
  return {
    async get(key) {
      const base = join(dir, requireFileKey(key));
      let metadata: string;
      let audio: Uint8Array;
      try {
        metadata = await readFile(`${base}.json`, "utf8");
        audio = new Uint8Array(await readFile(`${base}.bin`));
      } catch (err) {
        if (isMissing(err)) return undefined;
        throw err;
      }
      let parsed: EntryMetadata;
      try {
        parsed = JSON.parse(metadata) as EntryMetadata;
      } catch (err) {
        throw new Error(`createFileSpeechCache: ${base}.json is not JSON`, { cause: err });
      }
      return { ...parsed, audio };
    },
    async put(key, entry) {
      const base = join(dir, requireFileKey(key));
      await mkdir(dir, { recursive: true });
      const metadata: EntryMetadata = {
        mimeType: entry.mimeType,
        ...(entry.words === undefined ? {} : { words: entry.words }),
        ...(entry.durationSeconds === undefined ? {} : { durationSeconds: entry.durationSeconds }),
      };
      await writeAtomically(`${base}.bin`, entry.audio);
      await writeAtomically(`${base}.json`, JSON.stringify(metadata));
    },
  };
}
