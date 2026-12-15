/**
 * The `EvalStore` backends of the SDK: in memory and in files.
 *
 * Internal module, not part of the public API.
 */

import { randomUUID } from "node:crypto";
import { link, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { EvalRowResult } from "../../types/eval.js";
import type {
  DatasetVersion,
  EvalStore,
  ExperimentQuery,
  ExperimentRecord,
} from "../../types/experiment.js";
import { atomicWriteText } from "../persistence/atomic-write.js";
import { safeFilenameForId } from "../security/path-guard.js";

const DEFAULT_LIMIT = 100;

function selected(
  experiments: ExperimentRecord[],
  { name, dataset, limit = DEFAULT_LIMIT }: ExperimentQuery,
): ExperimentRecord[] {
  return experiments
    .filter((e) => (name ?? e.name) === e.name && (dataset ?? e.dataset) === e.dataset)
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, limit);
}

const byIndex = (a: EvalRowResult, b: EvalRowResult): number => a.index - b.index;

/**
 * Datasets and experiments in this process's memory, for tests and for runs nobody reads later.
 *
 * @public
 */
export class InMemoryEvalStore implements EvalStore {
  private readonly datasets = new Map<string, Map<number, DatasetVersion>>();
  private readonly experiments = new Map<string, ExperimentRecord>();
  private readonly rows = new Map<string, Map<number, EvalRowResult>>();

  async createDatasetVersion(version: DatasetVersion): Promise<boolean> {
    const versions = this.datasets.get(version.dataset) ?? new Map<number, DatasetVersion>();
    this.datasets.set(version.dataset, versions);
    if (versions.has(version.version)) return false;
    versions.set(version.version, structuredClone(version));
    return true;
  }

  async getDatasetVersion(dataset: string, version?: number): Promise<DatasetVersion | undefined> {
    const versions = this.datasets.get(dataset);
    return structuredClone(versions?.get(version ?? versions.size));
  }

  async createExperiment(experiment: ExperimentRecord): Promise<ExperimentRecord> {
    const stored = this.experiments.get(experiment.id);
    if (stored !== undefined) return stored;
    this.experiments.set(experiment.id, structuredClone(experiment));
    return experiment;
  }

  async getExperiment(id: string): Promise<ExperimentRecord | undefined> {
    return structuredClone(this.experiments.get(id));
  }

  async listExperiments(query: ExperimentQuery = {}): Promise<ExperimentRecord[]> {
    return selected([...this.experiments.values()], query);
  }

  async finishExperiment(
    id: string,
    end: Required<Pick<ExperimentRecord, "endedAt" | "aggregate">>,
  ): Promise<void> {
    const stored = this.experiments.get(id);
    if (stored !== undefined) this.experiments.set(id, { ...stored, ...end });
  }

  async saveRow(experimentId: string, row: EvalRowResult): Promise<void> {
    const rows = this.rows.get(experimentId) ?? new Map<number, EvalRowResult>();
    this.rows.set(experimentId, rows);
    const stored = rows.get(row.index);
    if (stored === undefined || stored.error !== undefined) {
      rows.set(row.index, structuredClone(row));
    }
  }

  async listRows(experimentId: string): Promise<EvalRowResult[]> {
    return [...(this.rows.get(experimentId)?.values() ?? [])].sort(byIndex);
  }
}

/** The parsed file, or `undefined` when there is none. */
async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** Write a file nobody wrote yet. A reader sees all of it or none: the name appears last. */
async function createJson(path: string, value: unknown): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true });
  const draft = `${path}.${randomUUID()}.draft`;
  await atomicWriteText(draft, JSON.stringify(value));
  try {
    await link(draft, path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  } finally {
    await rm(draft, { force: true });
  }
}

const numbered = (names: string[]): number[] =>
  names.flatMap((name) => /^(\d+)\.json$/.exec(name)?.slice(1).map(Number) ?? []);

/**
 * Datasets and experiments as JSON files under one directory, one file for each dataset version and
 * each row. Processes on one machine can share it; a row two of them run at the same time is kept
 * once.
 *
 * @public
 */
export class FileEvalStore implements EvalStore {
  constructor(private readonly dir: string) {}

  private datasetDir(dataset: string): string {
    return join(this.dir, "datasets", safeFilenameForId(dataset));
  }

  private experimentDir(id: string): string {
    return join(this.dir, "experiments", safeFilenameForId(id));
  }

  createDatasetVersion(version: DatasetVersion): Promise<boolean> {
    return createJson(join(this.datasetDir(version.dataset), `${version.version}.json`), version);
  }

  async getDatasetVersion(dataset: string, version?: number): Promise<DatasetVersion | undefined> {
    const dir = this.datasetDir(dataset);
    const wanted = version ?? Math.max(0, ...numbered(await namesIn(dir)));
    return readJson(join(dir, `${wanted}.json`));
  }

  async createExperiment(experiment: ExperimentRecord): Promise<ExperimentRecord> {
    const path = join(this.experimentDir(experiment.id), "experiment.json");
    if (await createJson(path, experiment)) return experiment;
    return (await readJson<ExperimentRecord>(path)) ?? experiment;
  }

  getExperiment(id: string): Promise<ExperimentRecord | undefined> {
    return readJson(join(this.experimentDir(id), "experiment.json"));
  }

  async listExperiments(query: ExperimentQuery = {}): Promise<ExperimentRecord[]> {
    const dir = join(this.dir, "experiments");
    const found = await Promise.all(
      (await namesIn(dir)).map((name) =>
        readJson<ExperimentRecord>(join(dir, name, "experiment.json")),
      ),
    );
    return selected(
      found.filter((experiment) => experiment !== undefined),
      query,
    );
  }

  async finishExperiment(
    id: string,
    end: Required<Pick<ExperimentRecord, "endedAt" | "aggregate">>,
  ): Promise<void> {
    const stored = await this.getExperiment(id);
    if (stored === undefined) return;
    const path = join(this.experimentDir(id), "experiment.json");
    await atomicWriteText(path, JSON.stringify({ ...stored, ...end }));
  }

  async saveRow(experimentId: string, row: EvalRowResult): Promise<void> {
    const path = join(this.experimentDir(experimentId), "rows", `${row.index}.json`);
    if (await createJson(path, row)) return;
    const stored = await readJson<EvalRowResult>(path);
    if (stored?.error !== undefined) await atomicWriteText(path, JSON.stringify(row));
  }

  async listRows(experimentId: string): Promise<EvalRowResult[]> {
    const dir = join(this.experimentDir(experimentId), "rows");
    const rows = await Promise.all(
      numbered(await namesIn(dir)).map((index) =>
        readJson<EvalRowResult>(join(dir, `${index}.json`)),
      ),
    );
    return rows.filter((row) => row !== undefined).sort(byIndex);
  }
}
