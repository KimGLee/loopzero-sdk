/**
 * Snapshot store interface + InMemory and JsonFile backends (ADR D235).
 *
 * EC-4 absorbed: serialization happens here. `JSON.stringify` failure raises
 * `WorkflowNotSerializableError` instead of letting the underlying `TypeError`
 * leak.
 *
 * Internal module, not part of the public API.
 */

import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ConfigurationError } from "../../errors.js";
import type {
  WorkflowHistoryEntry,
  WorkflowOptions,
  WorkflowRunLeases,
  WorkflowSnapshot,
  WorkflowSnapshotListing,
  WorkflowSnapshotStore,
} from "../../types/workflow.js";
import { WorkflowNotSerializableError } from "../../workflow-errors.js";
import { atomicWriteText } from "../persistence/atomic-write.js";
import { safeFilenameForId } from "../security/path-guard.js";

export type { WorkflowHistoryEntry, WorkflowSnapshotListing, WorkflowSnapshotStore };

function serializeEntry(entry: WorkflowHistoryEntry): string {
  try {
    return JSON.stringify(entry);
  } catch (err) {
    throw new WorkflowNotSerializableError(
      entry.stepId,
      err instanceof Error ? err : new Error(String(err)),
    );
  }
}

function toListing(s: WorkflowSnapshot): WorkflowSnapshotListing {
  return {
    runId: s.runId,
    workflowName: s.workflowName,
    suspendedAt: s.suspendedAt,
    status: s.status ?? "suspended",
    currentStepId: s.currentStepId,
    ...(s.failedStepId !== undefined ? { failedStepId: s.failedStepId } : {}),
    ...(s.error !== undefined ? { error: s.error } : {}),
  };
}

/** The first entry of a run keeps the run's input; later ones drop it. */
function entryForIndex(entry: WorkflowHistoryEntry, index: number): string {
  if (index === 0 || entry.runInput === undefined) return serializeEntry(entry);
  return serializeEntry({ ...entry, runInput: undefined });
}

/* ─── InMemory backend (default) ─── */

export class InMemoryWorkflowSnapshotStore implements WorkflowSnapshotStore {
  private readonly map = new Map<string, WorkflowSnapshot>();
  private readonly histories = new Map<string, string[]>();
  private readonly held = new Map<string, { token: string; until: number }>();

  private holds(runId: string, token: string): boolean {
    const lease = this.held.get(runId);
    return lease !== undefined && lease.token === token && lease.until > performance.now();
  }

  readonly leases: WorkflowRunLeases = {
    claim: async (runId, token, leaseMs) => {
      const now = performance.now();
      if ((this.held.get(runId)?.until ?? 0) > now) return false;
      this.held.set(runId, { token, until: now + leaseMs });
      return true;
    },
    renew: async (runId, token, leaseMs) => {
      if (!this.holds(runId, token)) return false;
      this.held.set(runId, { token, until: performance.now() + leaseMs });
      return true;
    },
    release: async (runId, token) => {
      if (this.held.get(runId)?.token === token) this.held.delete(runId);
    },
    save: async (snapshot, token) => {
      if (!this.holds(snapshot.runId, token)) return false;
      await this.save(snapshot);
      return true;
    },
    delete: async (runId, token) => {
      if (!this.holds(runId, token)) return false;
      await this.delete(runId);
      return true;
    },
    expired: async (runIds) => {
      const now = performance.now();
      return runIds.filter((id) => (this.held.get(id)?.until ?? Number.POSITIVE_INFINITY) <= now);
    },
  };

  async appendHistory(entry: WorkflowHistoryEntry): Promise<void> {
    const list = this.histories.get(entry.runId) ?? [];
    list.push(entryForIndex(entry, list.length));
    this.histories.set(entry.runId, list);
  }
  async history(runId: string): Promise<ReadonlyArray<WorkflowHistoryEntry>> {
    return (this.histories.get(runId) ?? []).map((raw) => JSON.parse(raw) as WorkflowHistoryEntry);
  }

  async save(snapshot: WorkflowSnapshot): Promise<void> {
    // Verify serializability even in-memory so behavior is consistent with json backend.
    try {
      JSON.stringify(snapshot);
    } catch (err) {
      throw new WorkflowNotSerializableError(
        snapshot.currentStepId,
        err instanceof Error ? err : new Error(String(err)),
      );
    }
    this.map.set(snapshot.runId, snapshot);
  }
  async load(runId: string): Promise<WorkflowSnapshot | undefined> {
    return this.map.get(runId);
  }
  async delete(runId: string): Promise<void> {
    this.map.delete(runId);
  }
  async list(workflowName?: string): Promise<ReadonlyArray<WorkflowSnapshotListing>> {
    return [...this.map.values()]
      .filter((s) => workflowName === undefined || s.workflowName === workflowName)
      .map(toListing);
  }
}

/* ─── Json file backend (opt-in) ─── */

class JsonFileWorkflowSnapshotStore implements WorkflowSnapshotStore {
  constructor(private readonly dir: string) {}

  private filePath(runId: string): string {
    return join(this.dir, `${runId}.json`);
  }

  async save(snapshot: WorkflowSnapshot): Promise<void> {
    let serialized: string;
    try {
      serialized = JSON.stringify(snapshot);
    } catch (err) {
      throw new WorkflowNotSerializableError(
        snapshot.currentStepId,
        err instanceof Error ? err : new Error(String(err)),
      );
    }
    await mkdir(this.dir, { recursive: true });
    await atomicWriteText(this.filePath(snapshot.runId), serialized);
  }

  async load(runId: string): Promise<WorkflowSnapshot | undefined> {
    try {
      const raw = await readFile(this.filePath(runId), "utf8");
      return JSON.parse(raw) as WorkflowSnapshot;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
  }

  async delete(runId: string): Promise<void> {
    try {
      await (await import("node:fs/promises")).unlink(this.filePath(runId));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }

  private historyDir(runId: string): string {
    return join(this.dir, safeFilenameForId(runId));
  }

  async appendHistory(entry: WorkflowHistoryEntry): Promise<void> {
    const dir = this.historyDir(entry.runId);
    await mkdir(dir, { recursive: true });
    const index = (await this.readEntriesOrEmpty(dir)).filter((f) => f.endsWith(".json")).length;
    await atomicWriteText(join(dir, `${index}-${entry.stepId}.json`), entryForIndex(entry, index));
  }

  async history(runId: string): Promise<ReadonlyArray<WorkflowHistoryEntry>> {
    const dir = this.historyDir(runId);
    const files = (await this.readEntriesOrEmpty(dir))
      .filter((f) => /^\d+-.*\.json$/.test(f))
      .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
    const out: WorkflowHistoryEntry[] = [];
    for (const f of files) {
      out.push(JSON.parse(await readFile(join(dir, f), "utf8")) as WorkflowHistoryEntry);
    }
    return out;
  }

  private async readEntriesOrEmpty(dir: string = this.dir): Promise<string[]> {
    try {
      return await readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  private async readSnapshotSafe(file: string): Promise<WorkflowSnapshot | undefined> {
    try {
      const raw = await readFile(join(this.dir, file), "utf8");
      return JSON.parse(raw) as WorkflowSnapshot;
    } catch {
      return undefined;
    }
  }

  async list(workflowName?: string): Promise<ReadonlyArray<WorkflowSnapshotListing>> {
    const entries = await this.readEntriesOrEmpty();
    const results: WorkflowSnapshotListing[] = [];
    for (const file of entries) {
      if (!file.endsWith(".json")) continue;
      const snap = await this.readSnapshotSafe(file);
      if (snap === undefined) continue;
      if (workflowName !== undefined && snap.workflowName !== workflowName) continue;
      results.push(toListing(snap));
    }
    return results;
  }
}

/* ─── Resolver: per-Workflow store cache ─── */

const memoryStore = new InMemoryWorkflowSnapshotStore();
const jsonStores = new Map<string, JsonFileWorkflowSnapshotStore>();

export function getSnapshotStoreFor(options: WorkflowOptions): WorkflowSnapshotStore {
  if (options.persistence?.backend === "store") {
    const store = options.persistence.store;
    if (store === undefined) {
      // Workflow.create() refuses this; the check is repeated so a bypass fails here, loudly.
      throw new ConfigurationError('persistence.store is required when backend = "store"');
    }
    return store;
  }
  if (options.persistence?.backend === "json") {
    const dir = options.persistence.dir as string; // schema enforces dir is set
    let store = jsonStores.get(dir);
    if (store === undefined) {
      store = new JsonFileWorkflowSnapshotStore(dir);
      jsonStores.set(dir, store);
    }
    return store;
  }
  return memoryStore;
}

/** Test seam — clear in-memory store between tests. */
export function __resetSnapshotStoresForTests(): void {
  jsonStores.clear();
  // memoryStore has private map; reset via assignment.
  // biome-ignore lint/suspicious/noExplicitAny: test-only seam
  (memoryStore as any).map.clear();
  // biome-ignore lint/suspicious/noExplicitAny: test-only seam
  (memoryStore as any).histories.clear();
  // biome-ignore lint/suspicious/noExplicitAny: test-only seam
  (memoryStore as any).held.clear();
}
