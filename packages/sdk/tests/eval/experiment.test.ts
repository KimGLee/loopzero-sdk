import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  Eval,
  type EvalStore,
  FileEvalStore,
  InMemoryEvalStore,
  type NamedScorer,
  runExperiment,
  Scorers,
  saveDataset,
} from "../../src/eval.js";
import type { SDKAgent } from "../../src/types/agent.js";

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

const dir = mkdtempSync(join(tmpdir(), "loopzero-experiments-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const memory = new InMemoryEvalStore();
/** Each call opens the same data again, as another process would. */
const stores: Array<[string, () => EvalStore]> = [
  ["InMemoryEvalStore", () => memory],
  ["FileEvalStore", () => new FileEvalStore(dir)],
];

async function storeWith(...inputs: string[]): Promise<InMemoryEvalStore> {
  const store = new InMemoryEvalStore();
  await saveDataset(
    store,
    "qa",
    inputs.map((input) => ({ input })),
  );
  return store;
}

const base = { name: "nightly", dataset: { name: "qa" }, agent: shouter(), concurrency: 1 };

describe.each(stores)("with %s, runExperiment", (_name, open) => {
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

  it("runs again only the row that ended in error, while others are missing", async () => {
    await saveDataset(open(), "errors", [{ input: "a" }, { input: "b" }, { input: "c" }]);
    const stop = new AbortController();
    const sent: string[] = [];
    const agent = shouter((input) => {
      sent.push(input);
      if (sent.length === 1) throw new Error("no answer");
      if (sent.length === 2) stop.abort();
    });
    const options = { ...base, id: "errors", dataset: { name: "errors" }, agent };
    const scorers = [Scorers.regex(/./)];
    await runExperiment({ ...options, scorers, store: open(), signal: stop.signal });
    const run = await runExperiment({ ...options, scorers, store: open() });

    expect(sent).toEqual(["a", "b", "a", "c"]);
    expect(run.aggregate.errorRows).toBe(0);
    const [listed] = await open().listExperiments({ dataset: "errors" });
    expect(listed).toMatchObject({ id: "errors", endedAt: run.endedAt });
  });

  it("gives each of several writers of a dataset a version of its own", async () => {
    const saved = await Promise.all(
      ["a", "b", "c"].map((input) => saveDataset(open(), "raced", [{ input }])),
    );
    expect(saved.map((v) => v.version).sort()).toEqual([1, 2, 3]);
  });
});

describe("runExperiment", () => {
  it("experiment rerun on an old dataset version scores the same items", async () => {
    const store = await storeWith("a", "b");
    const scorers = [Scorers.regex(/^A$/)];
    const first = await runExperiment({ ...base, store, scorers });
    await saveDataset(store, "qa", [{ input: "a changed" }, { input: "b" }, { input: "c" }]);

    const latest = await runExperiment({ ...base, store, scorers });
    const old = await runExperiment({
      ...base,
      store,
      scorers,
      dataset: { name: "qa", version: 1 },
    });

    expect(latest.dataset).toEqual({ name: "qa", version: 2 });
    expect(latest.rows.map((r) => r.input)).toEqual(["a changed", "b", "c"]);
    expect(old.dataset).toEqual({ name: "qa", version: 1 });
    const scored = (run: typeof old) => run.rows.map(({ input, scores }) => ({ input, scores }));
    expect(scored(old)).toEqual(scored(first));
    expect(old.id).not.toBe(first.id);
  });

  it("gives every row the scorer the experiment started with, though it is edited meanwhile", async () => {
    const store = await storeWith("a", "b", "c");
    const scorer: { -readonly [K in keyof NamedScorer]: NamedScorer[K] } = {
      name: "grade",
      score: () => {
        scorer.score = () => ({ score: 0 });
        return { score: 1 };
      },
    };
    const run = await runExperiment({ ...base, store, scorers: [scorer] });
    expect(run.rows.map((r) => r.meanScore)).toEqual([1, 1, 1]);
  });

  it("refuses to continue with what it was not started with, and says what changed", async () => {
    const store = await storeWith("a", "b");
    await saveDataset(store, "other", [{ input: "a" }]);
    const grade = (version: string) => ({ name: "grade", version, score: () => ({ score: 1 }) });
    const started = { ...base, id: "e1", store, scorers: [grade("1")] };
    await runExperiment({ ...started, signal: AbortSignal.abort() });

    await expect(runExperiment({ ...started, scorers: [grade("2")] })).rejects.toThrow(
      /scorer "grade" changed/,
    );
    await expect(runExperiment({ ...started, scorers: [grade("1"), grade("1")] })).rejects.toThrow(
      /other scorers/,
    );
    await expect(runExperiment({ ...started, trials: 2 })).rejects.toThrow(/1 trials/);
    await expect(
      runExperiment({ ...started, dataset: { name: "qa", version: 2 } }),
    ).rejects.toThrow(/version 1 of the dataset/);
    await expect(runExperiment({ ...started, dataset: { name: "other" } })).rejects.toMatchObject({
      code: "experiment_mismatch",
    });
    expect((await runExperiment(started)).complete).toBe(true);
  });

  it("records a declared version, and never a credential", async () => {
    const store = await storeWith("a");
    const judge = (apiKey: string, criteria = "polite") =>
      Scorers.llmJudge({ model: { id: "m" }, apiKey, criteria });
    const versionOf = async (scorer: NamedScorer) => {
      const run = await runExperiment({
        ...base,
        store,
        scorers: [scorer],
        signal: AbortSignal.abort(),
      });
      return run.scorers[0]?.version;
    };
    expect(await versionOf({ name: "x", version: "2026-12", score: () => ({ score: 1 }) })).toBe(
      "2026-12",
    );
    expect(await versionOf(judge("key-1"))).toBe(await versionOf(judge("key-2")));
    expect(await versionOf(judge("key-1"))).not.toBe(await versionOf(judge("key-1", "rude")));
  });

  it("repeats each row under trials, and resumes between them", async () => {
    const store = await storeWith("a", "b");
    const stop = new AbortController();
    const sent: string[] = [];
    const agent = shouter((input) => {
      sent.push(input);
      if (sent.length === 3) stop.abort();
    });
    const options = { ...base, id: "t", store, agent, trials: 2, scorers: [Scorers.regex(/A/)] };
    expect((await runExperiment({ ...options, signal: stop.signal })).complete).toBe(false);
    const run = await runExperiment(options);
    expect(sent).toEqual(["a", "a", "b", "b"]);
    expect(run.rows.map((r) => [r.input, r.meanScore, r.trialCount])).toEqual([
      ["a", 1, 2],
      ["b", 0, 2],
    ]);
  });

  it("stops when a row cannot be stored, instead of paying for rows it would lose", async () => {
    const store = await storeWith("a", "b", "c");
    store.saveRow = () => Promise.reject(new Error("disk full"));
    const onSend = vi.fn();
    await expect(
      runExperiment({ ...base, store, agent: shouter(onSend), scorers: [Scorers.regex(/A/)] }),
    ).rejects.toThrow("disk full");
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("needs a saved dataset with at least one entry", async () => {
    const store = new InMemoryEvalStore();
    await expect(
      runExperiment({ ...base, store, scorers: [Scorers.regex(/A/)] }),
    ).rejects.toMatchObject({ code: "dataset_not_found" });
    await expect(saveDataset(store, "qa", [])).rejects.toMatchObject({ code: "dataset_empty" });
  });
});

describe("score failures", () => {
  it("are listed apart from the scores", async () => {
    const run = await Eval.create({
      name: "failures",
      dataset: [{ input: "a" }, { input: "b" }],
      trials: 2,
      agent: shouter(),
      concurrency: 1,
      scorers: [
        {
          name: "flaky",
          score: (output) => {
            if (output === "B") throw new Error("judge is down");
            return { score: 1 };
          },
        },
      ],
    }).run();
    const failure = { index: 1, scorer: "flaky", error: "judge is down" };
    expect(run.scoreFailures).toEqual([failure, failure]);
    expect(run.rows.map((r) => r.meanScore)).toEqual([1, 0]);
  });
});
