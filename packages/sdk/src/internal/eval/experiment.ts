/**
 * Datasets with versions, and evals on them that a store keeps row by row.
 *
 * Internal module, not part of the public API.
 */

import { randomUUID } from "node:crypto";
import { ConfigurationError } from "../../errors.js";
import type { DatasetEntry, EvalRowResult } from "../../types/eval.js";
import type {
  DatasetVersion,
  EvalStore,
  ExperimentOptions,
  ExperimentRecord,
  ExperimentRun,
} from "../../types/experiment.js";
import { computeAggregate } from "./aggregate.js";
import { runEval } from "./runner.js";
import { scorerVersion } from "./scorer-version.js";
import { collapseTrials, scoreFailuresOf } from "./trials.js";

/**
 * Save `entries` as the next version of `dataset`. Entries equal to the latest version's save
 * nothing and resolve to that version.
 */
export async function saveDataset(
  store: EvalStore,
  dataset: string,
  entries: readonly DatasetEntry[],
): Promise<DatasetVersion> {
  if (entries.length === 0) {
    throw new ConfigurationError(`dataset "${dataset}" needs at least one entry`, {
      code: "dataset_empty",
    });
  }
  const saved = JSON.stringify(entries);
  for (;;) {
    const latest = await store.getDatasetVersion(dataset);
    if (latest !== undefined && JSON.stringify(latest.entries) === saved) return latest;
    const next: DatasetVersion = {
      dataset,
      version: (latest?.version ?? 0) + 1,
      entries: JSON.parse(saved) as DatasetEntry[],
      createdAt: Date.now(),
    };
    // Lost to another writer: read again and take the version after theirs.
    if (await store.createDatasetVersion(next)) return next;
  }
}

async function datasetOf(
  store: EvalStore,
  name: string,
  version?: number,
): Promise<DatasetVersion> {
  const found = await store.getDatasetVersion(name, version);
  if (found !== undefined) return found;
  throw new ConfigurationError(
    `no ${version === undefined ? "version" : `version ${version}`} of dataset "${name}" in the store; save it with saveDataset`,
    { code: "dataset_not_found" },
  );
}

type Plan = Pick<ExperimentRecord, "dataset" | "scorers" | "trials"> & { version?: number };

/** What the options ask for that the stored experiment was not started with. */
function differenceOf(stored: ExperimentRecord, asked: Plan): string | undefined {
  if (stored.dataset !== asked.dataset) return `it runs on dataset "${stored.dataset}"`;
  if (asked.version !== undefined && asked.version !== stored.datasetVersion) {
    return `it runs on version ${stored.datasetVersion} of the dataset`;
  }
  if (stored.trials !== asked.trials) return `it runs ${stored.trials} trials`;
  if (stored.scorers.length !== asked.scorers.length) return "it has other scorers";
  const changed = stored.scorers.find(
    ({ name, version }, i) =>
      asked.scorers[i]?.name !== name || asked.scorers[i]?.version !== version,
  );
  return changed === undefined ? undefined : `scorer "${changed.name}" changed since it started`;
}

/** The stored experiment with the id of `options`, or a new one. */
async function openExperiment(options: ExperimentOptions): Promise<ExperimentRecord> {
  const { store, dataset } = options;
  const asked: Plan = {
    dataset: dataset.name,
    scorers: options.scorers.map((scorer, i) => ({
      name: typeof scorer === "function" ? `scorer-${i}` : scorer.name,
      version: scorerVersion(scorer),
    })),
    trials: options.trials ?? 1,
    ...(dataset.version === undefined ? {} : { version: dataset.version }),
  };
  const started = options.id === undefined ? undefined : await store.getExperiment(options.id);
  const stored =
    started ??
    (await store.createExperiment({
      id: options.id ?? randomUUID(),
      name: options.name,
      dataset: asked.dataset,
      datasetVersion: (await datasetOf(store, dataset.name, dataset.version)).version,
      scorers: asked.scorers,
      trials: asked.trials,
      ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
      startedAt: Date.now(),
    }));
  const difference = differenceOf(stored, asked);
  if (difference === undefined) return stored;
  throw new ConfigurationError(
    `experiment "${stored.id}" cannot continue with these options: ${difference}. Start a new one under another id.`,
    { code: "experiment_mismatch" },
  );
}

export async function runExperiment(options: ExperimentOptions): Promise<ExperimentRun> {
  const { store, signal, classify } = options;
  const experiment = await openExperiment(options);
  const { id, trials } = experiment;
  const { entries } = await datasetOf(store, experiment.dataset, experiment.datasetVersion);
  const stands = (row: EvalRowResult): boolean => row.error === undefined;
  const done = new Set((await store.listRows(id)).filter(stands).map((row) => row.index));
  const total = entries.length * trials;

  const ran = await runEval(
    { ...options, dataset: entries as DatasetEntry[] },
    {
      ...(signal === undefined ? {} : { signal }),
      ...(classify === undefined ? {} : { classify }),
    },
    {
      runId: id,
      has: (index) => experiment.endedAt !== undefined || done.has(index),
      save: (row) => store.saveRow(id, row),
    },
  );

  // The store is read again because another process may have run some of the rows.
  const rows = await store.listRows(id);
  const finalRows = trials > 1 ? collapseTrials(rows, trials) : rows;
  const aggregate = experiment.aggregate ?? computeAggregate(finalRows);
  const complete = rows.length === total;
  const endedAt = experiment.endedAt ?? ran.endedAt;
  if (complete && experiment.endedAt === undefined) {
    await store.finishExperiment(id, { endedAt, aggregate });
  }
  return {
    id,
    name: experiment.name,
    startedAt: experiment.startedAt,
    endedAt,
    durationMs: endedAt - experiment.startedAt,
    aggregate,
    rows: finalRows,
    scoreFailures: scoreFailuresOf(rows),
    ...(experiment.metadata === undefined ? {} : { metadata: experiment.metadata }),
    dataset: { name: experiment.dataset, version: experiment.datasetVersion },
    scorers: experiment.scorers,
    complete,
  };
}
