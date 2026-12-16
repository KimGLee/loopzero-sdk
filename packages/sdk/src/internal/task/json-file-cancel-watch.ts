/**
 * `JsonFileTaskStore.subscribeCancelRequests`: watches the store directory and reports each task
 * whose file says it is running with `cancelRequested: true`. Writers replace a task file by
 * renaming a temporary file over it, so one write is one directory event naming the task file.
 *
 * Internal module, not part of the public API.
 */

import { type FSWatcher, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { TaskCancelWatchError } from "../../task-errors.js";
import type { TaskHandle } from "../../types/task.js";
import { isValidTaskId } from "./task-id.js";

/** The task id a directory entry belongs to, or `undefined` for temporary and foreign files. */
function taskIdOf(filename: string | null): string | undefined {
  if (filename === null || !filename.endsWith(".json") || filename.includes(".tmp")) return;
  const id = filename.slice(0, -".json".length);
  return isValidTaskId(id, true) ? id : undefined;
}

async function readRequest(dir: string, id: string): Promise<boolean> {
  let raw: string;
  try {
    raw = await readFile(join(dir, `${id}.json`), "utf8");
  } catch (err) {
    // Deleted between the event and the read: eviction, or a test cleaning up.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  const handle = JSON.parse(raw) as TaskHandle;
  return handle.state === "running" && handle.cancelRequested === true;
}

export function watchCancelRequests(
  dir: string,
  listener: (taskId: string) => void,
  onError: (error: Error) => void,
): () => void {
  let closed = false;
  const fail = (message: string, cause: unknown): void => {
    if (!closed) onError(new TaskCancelWatchError(message, { cause }));
  };
  const check = (id: string): void => {
    readRequest(dir, id).then(
      (requested) => {
        if (requested && !closed) listener(id);
      },
      (err: unknown) => fail(`could not read task ${id} in ${dir}: ${String(err)}`, err),
    );
  };
  let watcher: FSWatcher;
  try {
    // Not persistent: a watch alone must not keep the process alive.
    watcher = watch(dir, { persistent: false }, (_event, filename) => {
      const id = taskIdOf(filename);
      if (id !== undefined && !closed) check(id);
    });
  } catch (err) {
    throw new TaskCancelWatchError(`could not watch the task store directory ${dir}`, {
      cause: err,
    });
  }
  watcher.on("error", (err) => {
    fail(`stopped watching the task store directory ${dir}: ${err.message}`, err);
    closed = true;
    watcher.close();
  });
  return () => {
    closed = true;
    watcher.close();
  };
}
