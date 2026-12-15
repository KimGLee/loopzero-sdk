import type {
  DatasetEntry,
  EvalAggregate,
  EvalOptions,
  EvalRowResult,
  EvalRun,
  EvalRunOptions,
} from "./eval.js";

/** The entries a dataset had when one version of it was saved. They never change. */
export interface DatasetVersion {
  readonly dataset: string;
  /** 1 for the first. */
  readonly version: number;
  readonly entries: readonly DatasetEntry[];
  readonly createdAt: number;
}

/** What an experiment was started with, and its aggregate once every row is in. */
export interface ExperimentRecord {
  readonly id: string;
  readonly name: string;
  readonly dataset: string;
  readonly datasetVersion: number;
  /** The scorers and the version each one had. */
  readonly scorers: ReadonlyArray<{ readonly name: string; readonly version: string }>;
  readonly trials: number;
  readonly metadata?: Record<string, unknown>;
  readonly startedAt: number;
  /** Absent while rows are missing. */
  readonly endedAt?: number;
  readonly aggregate?: EvalAggregate;
}

export interface ExperimentQuery {
  readonly name?: string;
  readonly dataset?: string;
  /** Default 100. */
  readonly limit?: number;
}

/**
 * Where datasets and experiments are kept. Everything in it is JSON. `runExperiment` and
 * `saveDataset` are what calls it.
 */
export interface EvalStore {
  /** Keep a version. Resolves to `false`, changing nothing, when that version exists. */
  createDatasetVersion(version: DatasetVersion): Promise<boolean>;
  /** One version, the latest when none is given; `undefined` when there is no such version. */
  getDatasetVersion(dataset: string, version?: number): Promise<DatasetVersion | undefined>;
  /** Keep a new experiment, or resolve to the one that already has its id. */
  createExperiment(experiment: ExperimentRecord): Promise<ExperimentRecord>;
  getExperiment(id: string): Promise<ExperimentRecord | undefined>;
  /** The latest first. */
  listExperiments(query?: ExperimentQuery): Promise<ExperimentRecord[]>;
  finishExperiment(
    id: string,
    end: { readonly endedAt: number; readonly aggregate: EvalAggregate },
  ): Promise<void>;
  /**
   * Keep the row of one `index`. The first row without an `error` stands: a later one for the same
   * index is dropped, while a row with an `error` is replaced.
   */
  saveRow(experimentId: string, row: EvalRowResult): Promise<void>;
  /** In order of `index`. */
  listRows(experimentId: string): Promise<EvalRowResult[]>;
}

/** Options for `runExperiment`: those of an eval, on a saved dataset. */
export interface ExperimentOptions
  extends Omit<EvalOptions, "dataset">,
    Pick<EvalRunOptions, "signal" | "classify"> {
  readonly store: EvalStore;
  /** A dataset saved with `saveDataset`, the latest version unless `version` says otherwise. */
  readonly dataset: { readonly name: string; readonly version?: number };
  /**
   * The experiment's id. Running an id again continues it: the rows already stored are kept, and the
   * missing ones and those that ended in error run. Once every row is in, the id returns what was
   * stored and runs nothing. Default: a new id.
   */
  readonly id?: string;
}

/** An `EvalRun` with what it ran on. Its `id` is the experiment's. */
export interface ExperimentRun extends EvalRun {
  readonly dataset: { readonly name: string; readonly version: number };
  readonly scorers: ExperimentRecord["scorers"];
  /** `false` when the run was aborted with rows missing. Run the same id again to continue. */
  readonly complete: boolean;
}
