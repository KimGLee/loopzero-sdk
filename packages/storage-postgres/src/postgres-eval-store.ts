import type {
  DatasetVersion,
  EvalAggregate,
  EvalRowResult,
  EvalStore,
  ExperimentQuery,
  ExperimentRecord,
} from "loopzero-sdk/eval";

import { EVAL_TRACK } from "./internal/family-tracks.js";
import { type PostgresConnectionOptions, PostgresStoreBase } from "./internal/store-base.js";

/**
 * Options for {@link PostgresEvalStore}. Give exactly one of `connectionString` and `pool`.
 *
 * @public
 */
export type PostgresEvalStoreOptions = PostgresConnectionOptions;

const DEFAULT_LIST_LIMIT = 100;

/** One JSON record per row of the result. */
interface RecordRow {
  readonly record: string;
}

function parsed<T>(rows: readonly RecordRow[]): T[] {
  return rows.map(({ record }) => JSON.parse(record) as T);
}

/**
 * The datasets and experiments of `loopzero-sdk/eval` in PostgreSQL, so an experiment one process
 * started continues in another. Pass it as `store` to `saveDataset` and `runExperiment`.
 *
 * @public
 */
export class PostgresEvalStore extends PostgresStoreBase implements EvalStore {
  constructor(options: PostgresEvalStoreOptions) {
    super("PostgresEvalStore", options, [EVAL_TRACK]);
  }

  async createDatasetVersion(version: DatasetVersion): Promise<boolean> {
    const created = await this.query(
      "writeEval",
      `INSERT INTO ${this.quotedSchema}.eval_datasets (dataset, version, record) VALUES ($1, $2, $3) ` +
        "ON CONFLICT DO NOTHING RETURNING version",
      [version.dataset, version.version, JSON.stringify(version)],
    );
    return created.length > 0;
  }

  async getDatasetVersion(dataset: string, version?: number): Promise<DatasetVersion | undefined> {
    const rows = await this.query<RecordRow>(
      "readEval",
      `SELECT record FROM ${this.quotedSchema}.eval_datasets ` +
        "WHERE dataset = $1 AND ($2::integer IS NULL OR version = $2) ORDER BY version DESC LIMIT 1",
      [dataset, version ?? null],
    );
    return parsed<DatasetVersion>(rows)[0];
  }

  async createExperiment(experiment: ExperimentRecord): Promise<ExperimentRecord> {
    const { id, name, dataset, startedAt } = experiment;
    await this.query(
      "writeEval",
      `INSERT INTO ${this.quotedSchema}.eval_experiments (experiment_id, name, dataset, started_at, record) ` +
        "VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
      [id, name, dataset, startedAt, JSON.stringify(experiment)],
    );
    return (await this.getExperiment(id)) ?? experiment;
  }

  async getExperiment(id: string): Promise<ExperimentRecord | undefined> {
    const rows = await this.query<RecordRow>(
      "readEval",
      `SELECT record FROM ${this.quotedSchema}.eval_experiments WHERE experiment_id = $1`,
      [id],
    );
    return parsed<ExperimentRecord>(rows)[0];
  }

  async listExperiments({
    name,
    dataset,
    limit,
  }: ExperimentQuery = {}): Promise<ExperimentRecord[]> {
    const rows = await this.query<RecordRow>(
      "readEval",
      `SELECT record FROM ${this.quotedSchema}.eval_experiments ` +
        "WHERE ($1::text IS NULL OR name = $1) AND ($2::text IS NULL OR dataset = $2) " +
        "ORDER BY started_at DESC LIMIT $3",
      [name ?? null, dataset ?? null, limit ?? DEFAULT_LIST_LIMIT],
    );
    return parsed(rows);
  }

  async finishExperiment(
    id: string,
    end: { readonly endedAt: number; readonly aggregate: EvalAggregate },
  ): Promise<void> {
    const stored = await this.getExperiment(id);
    await this.query(
      "writeEval",
      `UPDATE ${this.quotedSchema}.eval_experiments SET record = $2 WHERE experiment_id = $1`,
      [id, JSON.stringify({ ...stored, ...end })],
    );
  }

  async saveRow(experimentId: string, row: EvalRowResult): Promise<void> {
    await this.query(
      "writeEval",
      `INSERT INTO ${this.quotedSchema}.eval_rows AS stored (experiment_id, row_index, failed, record) ` +
        "VALUES ($1, $2, $3, $4) ON CONFLICT (experiment_id, row_index) DO UPDATE " +
        "SET failed = EXCLUDED.failed, record = EXCLUDED.record WHERE stored.failed",
      [experimentId, row.index, row.error !== undefined, JSON.stringify(row)],
    );
  }

  async listRows(experimentId: string): Promise<EvalRowResult[]> {
    const rows = await this.query<RecordRow>(
      "readEval",
      `SELECT record FROM ${this.quotedSchema}.eval_rows WHERE experiment_id = $1 ORDER BY row_index`,
      [experimentId],
    );
    return parsed(rows);
  }
}
