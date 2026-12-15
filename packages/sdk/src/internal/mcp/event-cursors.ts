/** Where the position of each watched MCP event is kept. @internal */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ConfigurationError } from "../../errors.js";
import { atomicWriteJson } from "../persistence/atomic-write.js";
import type { McpEventCursorStore } from "./event-feed.js";

/** The same arguments in another order are the same subscription. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => [key, canonical(item)]),
  );
}

/** A hash, because arguments may hold an address or a name that has no business in a store. */
export function cursorKey(server: string, event: string, args: Record<string, unknown>): string {
  const subscription = JSON.stringify([server, event, canonical(args)]);
  return createHash("sha256").update(subscription).digest("hex");
}

export function memoryCursors(): McpEventCursorStore {
  const cursors = new Map<string, string>();
  return {
    get: async (key) => cursors.get(key),
    set: async (key, cursor) => void cursors.set(key, cursor),
  };
}

const FILE = z.record(z.string(), z.string());

/** One JSON file, for one process: it is read once and written whole, one write at a time. */
export function fileCursors(path: string): McpEventCursorStore {
  let loaded: Promise<Record<string, string>> | undefined;
  let writing: Promise<void> = Promise.resolve();
  const load = async (): Promise<Record<string, string>> => {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
    try {
      return FILE.parse(JSON.parse(text));
    } catch (cause) {
      throw new ConfigurationError(`MCP event cursors: ${path} is not a cursor file`, {
        code: "mcp_event_cursors_invalid",
        cause,
      });
    }
  };
  const cursors = (): Promise<Record<string, string>> => {
    loaded ??= load();
    return loaded;
  };
  return {
    get: async (key) => (await cursors())[key],
    set: async (key, cursor) => {
      const all = await cursors();
      all[key] = cursor;
      const write = writing.then(() => atomicWriteJson(path, all));
      writing = write.catch(() => undefined);
      await write;
    },
  };
}
