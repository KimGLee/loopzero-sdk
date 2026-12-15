/** Where observational memory keeps what it observed, per conversation. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ConfigurationError } from "loopzero-sdk";
import { appendJsonl, atomicWriteJson } from "loopzero-sdk/persistence";
import type { ObservedTurn, ObservedUpTo } from "./transcript.js";

/** One set of observations, and when it was made. */
export interface Observation {
  /** ISO 8601. */
  at: string;
  text: string;
  /** 0 as the observer wrote it; 1 to 3 is how hard the reflector had to condense it. */
  level: number;
}

/** What is known about one conversation. */
export interface ObservationRecord {
  observations: Observation[];
  observed: ObservedUpTo;
  /** Number of turns in the archive. */
  turns: number;
}

/** A turn that left the prompt. `index` counts from the first turn of the conversation. */
export interface ArchivedTurn extends ObservedTurn {
  index: number;
  /** When it was archived, ISO 8601. */
  at: string;
}

/**
 * Storage for {@link createObservationalMemory}. `conversationId` is the agent's id. Runs of one
 * agent take turns, so one conversation has one writer.
 */
export interface ObservationStore {
  load(conversationId: string): Promise<ObservationRecord | undefined>;
  /** Called after `archive`, with the count that includes its turns. */
  save(conversationId: string, record: ObservationRecord): Promise<void>;
  /** Adds turns. After a crash before `save`, the same indexes come again and replace the old. */
  archive(conversationId: string, turns: readonly ArchivedTurn[]): Promise<void>;
  /** The newest `limit` turns whose index is below `before`, oldest first. */
  page(conversationId: string, before: number, limit: number): Promise<ArchivedTurn[]>;
}

function newestBelow(
  turns: ReadonlyMap<number, ArchivedTurn>,
  before: number,
  limit: number,
): ArchivedTurn[] {
  return [...turns.values()]
    .filter((turn) => turn.index < before)
    .sort((a, b) => a.index - b.index)
    .slice(-limit);
}

/** Keeps everything in this process. */
export function createInMemoryObservationStore(): ObservationStore {
  const records = new Map<string, ObservationRecord>();
  const archives = new Map<string, Map<number, ArchivedTurn>>();
  return {
    load: async (id) => structuredClone(records.get(id)),
    save: async (id, record) => void records.set(id, structuredClone(record)),
    archive: async (id, turns) => {
      const archive = archives.get(id) ?? new Map<number, ArchivedTurn>();
      for (const turn of turns) archive.set(turn.index, turn);
      archives.set(id, archive);
    },
    page: async (id, before, limit) => newestBelow(archives.get(id) ?? new Map(), before, limit),
  };
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function isRecord(value: unknown): value is ObservationRecord {
  const record = value as Partial<ObservationRecord> | null;
  return (
    Array.isArray(record?.observations) &&
    typeof record.turns === "number" &&
    typeof record.observed?.parts === "number" &&
    typeof record.observed.lastPart === "string"
  );
}

function parseRecord(path: string, text: string): ObservationRecord {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  if (isRecord(value)) return value;
  throw new ConfigurationError(`observational memory: ${path} is not an observation record`, {
    code: "observation_record_invalid",
  });
}

/** A crash can leave half a line at the end of the archive. The next turns carry it again. */
function parseTurn(line: string): ArchivedTurn | undefined {
  try {
    return JSON.parse(line) as ArchivedTurn;
  } catch {
    return undefined;
  }
}

/** Keeps two files per conversation in `directory`, readable by this user only. */
export function createFileObservationStore(directory: string): ObservationStore {
  const pathOf = (id: string, suffix: string): string =>
    join(directory, `${createHash("sha256").update(id).digest("hex")}${suffix}`);
  return {
    load: async (id) => {
      const path = pathOf(id, ".json");
      const text = await readIfPresent(path);
      return text === undefined ? undefined : parseRecord(path, text);
    },
    save: (id, record) => atomicWriteJson(pathOf(id, ".json"), record),
    archive: async (id, turns) => {
      for (const turn of turns) appendJsonl(pathOf(id, ".turns.jsonl"), turn);
    },
    page: async (id, before, limit) => {
      const text = (await readIfPresent(pathOf(id, ".turns.jsonl"))) ?? "";
      const turns = text.split("\n").flatMap((line) => parseTurn(line) ?? []);
      return newestBelow(new Map(turns.map((turn) => [turn.index, turn])), before, limit);
    },
  };
}
