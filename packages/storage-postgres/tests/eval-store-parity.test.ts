/**
 * `PostgresEvalStore` against a real PostgreSQL (see `_postgres.ts`), side by side with the SDK's own
 * stores: an experiment has to behave the same whichever one keeps it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKAgent } from "loopzero-sdk";
import {
  type EvalRowResult,
  type EvalStore,
  type ExperimentRecord,
  FileEvalStore,
  InMemoryEvalStore,
  runExperiment,
  saveDataset,
} from "loopzero-sdk/eval";
import { afterAll, describe, expect, it } from "vitest";

import { PostgresEvalStore } from "../src/index.js";
import { dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

/** An agent that answers with the message in capitals and tells `onSend` what it got. */
function shouter(onSend: (input: string) => void = () => undefined): SDKAgent {
  return {
    agentId: "shouter",
    send: async (input: string) => {
      onSend(input);
      return { wait: async () => ({ status: "finished", result: input.toUpperCase() }) };
    },
  } as unknown as SDKAgent;
}

const row = (index: number, more: Partial<EvalRowResult> = {}): EvalRowResult => ({
  index,
  input: `q${index}`,
  output: "",
  scores: [],
  meanScore: 0,
  durationMs: 1,
  ...more,
});

const record = (id: string, more: Partial<ExperimentRecord> = {}): ExperimentRecord => ({
  id,
  name: "nightly",
  dataset: "qa",
  datasetVersion: 1,
  scorers: [{ name: "exact", version: "1" }],
  trials: 1,
  startedAt: 1,
  ...more,
});

/** `open` returns a store over the same data each time, as another process would have. */
function describeEvalStore(name: string, open: () => EvalStore, skip = false): void {
  describe.skipIf(skip)(`${name} keeps datasets and experiments`, () => {
    it("numbers the versions of a dataset and keeps the old ones", async () => {
      const dataset = "Support questions / é";
      const first = await saveDataset(open(), dataset, [{ input: "a", metadata: { b: 1, a: 2 } }]);
      const same = await saveDataset(open(), dataset, [{ input: "a", metadata: { b: 1, a: 2 } }]);
      const second = await saveDataset(open(), dataset, [{ input: "a" }, { input: "b" }]);

      expect([first.version, same.version, second.version]).toEqual([1, 1, 2]);
      expect((await open().getDatasetVersion(dataset, 1))?.entries).toEqual(first.entries);
      expect(await open().getDatasetVersion(dataset)).toEqual(second);
      expect(await open().getDatasetVersion(dataset, 3)).toBeUndefined();
      expect(await open().getDatasetVersion("nobody saved this")).toBeUndefined();
    });

    it("gives each of several writers a version of its own", async () => {
      const saved = await Promise.all(
        ["a", "b", "c", "d"].map((input) => saveDataset(open(), "raced", [{ input }])),
      );
      expect(saved.map((v) => v.version).sort()).toEqual([1, 2, 3, 4]);
    });

    it("keeps the first experiment created under an id", async () => {
      const first = record("twice", { metadata: { run: 1 } });
      expect(await open().createExperiment(first)).toEqual(first);
      expect(await open().createExperiment(record("twice", { name: "other" }))).toEqual(first);
      expect(await open().getExperiment("twice")).toEqual(first);
      expect(await open().getExperiment("never")).toBeUndefined();
    });

    it("lists experiments by name and dataset, the latest first", async () => {
      const store = open();
      for (const [id, startedAt] of [
        ["l1", 10],
        ["l3", 30],
        ["l2", 20],
      ] as const) {
        await store.createExperiment(record(id, { name: "listed", startedAt }));
      }
      const listed = await open().listExperiments({ name: "listed", limit: 2 });
      expect(listed.map(({ id }) => id)).toEqual(["l3", "l2"]);
      expect(await open().listExperiments({ name: "listed", dataset: "other" })).toEqual([]);
    });

    it("keeps the first good row of an index, and replaces one that ended in error", async () => {
      await open().createExperiment(record("rows"));
      await open().saveRow("rows", row(10, { output: "ten" }));
      await open().saveRow("rows", row(2, { error: "no answer" }));
      await open().saveRow("rows", row(2, { output: "two" }));
      await open().saveRow("rows", row(2, { output: "late" }));

      const rows = await open().listRows("rows");
      expect(rows.map(({ index, output }) => [index, output])).toEqual([
        [2, "two"],
        [10, "ten"],
      ]);
      expect(await open().listRows("no such experiment")).toEqual([]);
    });

    it("continues an experiment that another process left halfway", async () => {
      await saveDataset(open(), "resumed", [{ input: "a" }, { input: "b" }, { input: "c" }]);
      const stop = new AbortController();
      const options = {
        id: "left halfway",
        name: "resumed",
        dataset: { name: "resumed" },
        scorers: [{ name: "long", score: (output: string) => ({ score: output.length }) }],
        concurrency: 1,
      };
      const before = await runExperiment({
        ...options,
        store: open(),
        signal: stop.signal,
        agent: shouter((input) => input === "b" && stop.abort()),
      });
      expect([before.complete, before.rows.length]).toEqual([false, 2]);
      expect((await open().getExperiment(options.id))?.endedAt).toBeUndefined();

      const sent: string[] = [];
      const resume = () =>
        runExperiment({ ...options, store: open(), agent: shouter((input) => sent.push(input)) });
      const after = await resume();
      expect(sent).toEqual(["c"]);
      expect(after.complete).toBe(true);
      expect(after.rows.map(({ output }) => output)).toEqual(["A", "B", "C"]);
      expect((await open().getExperiment(options.id))?.aggregate).toEqual(after.aggregate);

      expect((await resume()).rows).toEqual(after.rows);
      expect(sent).toEqual(["c"]);
    });
  });
}

const dir = mkdtempSync(join(tmpdir(), "loopzero-evals-"));
const memory = new InMemoryEvalStore();
describeEvalStore("InMemoryEvalStore", () => memory);
describeEvalStore("FileEvalStore", () => new FileEvalStore(dir));

const schemaName = freshSchemaName("evals");
const opened: PostgresEvalStore[] = [];
describeEvalStore(
  "PostgresEvalStore",
  () => {
    const store = new PostgresEvalStore({ connectionString: PG_URL, schemaName });
    opened.push(store);
    return store;
  },
  NO_PG,
);

afterAll(async () => {
  for (const store of opened) await store.dispose();
  await dropCreatedSchemas();
  rmSync(dir, { recursive: true, force: true });
});
