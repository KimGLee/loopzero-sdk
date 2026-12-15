/**
 * Evals inside a vitest suite: matchers that fail a test below a limit, and a reporter that prints
 * every score a matcher saw, the passing ones included.
 *
 *   // in a test
 *   import { evalMatchers } from "loopzero-sdk/eval/vitest";
 *   expect.extend(evalMatchers);
 *   expect(await Eval.create({ ... }).run()).toMeetEvalThresholds({ minMeanScore: 0.8 });
 *
 *   // in vitest.config.ts
 *   import { EvalReporter } from "loopzero-sdk/eval/vitest";
 *   export default defineConfig({ test: { reporters: ["default", new EvalReporter()] } });
 *
 * Nothing here loads vitest at run time: it is named for its types only.
 *
 * @public
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type {} from "vitest";
import { clampScore } from "../internal/eval/aggregate.js";
import { assertEval, EvalThresholdError } from "../internal/eval/assert.js";
import { redactSecrets } from "../internal/security/redact.js";
import type {
  ConversationMessage,
  EvalRun,
  EvalThresholds,
  NamedScorer,
  ScoredToolCall,
} from "../types/eval.js";

/** What a scorer may need besides the output, for {@link EvalMatchers.toScoreAtLeast}. */
export interface ScoredOutputDetails {
  readonly expected?: unknown;
  readonly input?: string;
  readonly metadata?: Record<string, unknown>;
  readonly toolCalls?: readonly ScoredToolCall[];
  readonly conversation?: readonly ConversationMessage[];
}

/** The assertions `expect.extend(evalMatchers)` adds. */
export interface EvalMatchers<R = unknown> {
  /** The received `EvalRun` meets every threshold; the failure lists each one it missed. */
  toMeetEvalThresholds(thresholds: EvalThresholds): R;
  /** The received output gets at least `min`, from 0 to 1, from `scorer`. Await it. */
  toScoreAtLeast(scorer: NamedScorer, min: number, details?: ScoredOutputDetails): Promise<R>;
}

declare module "vitest" {
  // biome-ignore lint/suspicious/noExplicitAny: the declaration merges only with vitest's own signature.
  interface Matchers<T = any> extends EvalMatchers<T> {}
}

/** One score a matcher saw, as {@link EvalReporter} prints and writes it. */
export interface RecordedEval {
  /** The eval's name, or the scorer's for a single output. */
  readonly name: string;
  readonly score: number;
  readonly pass: boolean;
  /** What was missed, when the score did not pass. */
  readonly detail?: string;
  /** Mean per scorer, for a whole run. */
  readonly perScorer?: Readonly<Record<string, number>>;
}

const META_KEY = "loopzeroEvals";

/** The parts of vitest's matcher state used here. */
interface MatcherState {
  readonly isNot?: boolean;
  readonly task?: { readonly meta: object };
}

interface MatcherResult {
  pass: boolean;
  message: () => string;
}

/** Leaves the score on the running test, which is how it reaches the reporter's process. */
function record(state: MatcherState, entry: RecordedEval): void {
  const meta = state.task?.meta as Record<string, RecordedEval[] | undefined> | undefined;
  if (meta === undefined) return;
  const entries = meta[META_KEY] ?? [];
  entries.push(entry);
  meta[META_KEY] = entries;
}

function missedThresholds(
  run: EvalRun,
  thresholds: EvalThresholds,
): EvalThresholdError | undefined {
  try {
    assertEval(run, thresholds);
    return undefined;
  } catch (err) {
    if (err instanceof EvalThresholdError) return err;
    throw err;
  }
}

function isEvalRun(value: unknown): value is EvalRun {
  const run = value as Partial<EvalRun> | null | undefined;
  return typeof run?.name === "string" && typeof run.aggregate?.meanScore === "number";
}

/** A test that asserts with `.not` passes when the limit is missed. */
function outcome(state: MatcherState, met: boolean): boolean {
  return state.isNot === true ? !met : met;
}

function toMeetEvalThresholds(
  this: MatcherState,
  received: unknown,
  thresholds: EvalThresholds,
): MatcherResult {
  if (!isEvalRun(received)) {
    throw new TypeError("toMeetEvalThresholds expects the EvalRun that Eval.run() resolves to");
  }
  const missed = missedThresholds(received, thresholds);
  const perScorer = Object.entries(received.aggregate.perScorer).map(([k, v]) => [k, v.mean]);
  record(this, {
    name: received.name,
    score: received.aggregate.meanScore,
    pass: outcome(this, missed === undefined),
    ...(missed !== undefined && {
      detail: missed.failures.map((f) => `${f.metric} < ${f.threshold}`).join(", "),
    }),
    perScorer: Object.fromEntries(perScorer),
  });
  return {
    pass: missed === undefined,
    message: () => missed?.message ?? `Eval "${received.name}" met every threshold`,
  };
}

async function toScoreAtLeast(
  this: MatcherState,
  received: unknown,
  scorer: NamedScorer,
  min: number,
  details: ScoredOutputDetails = {},
): Promise<MatcherResult> {
  if (typeof received !== "string") {
    throw new TypeError("toScoreAtLeast expects the output to score, as a string");
  }
  if (!(min >= 0 && min <= 1)) {
    throw new RangeError(`toScoreAtLeast takes a limit between 0 and 1, got ${min}`);
  }
  const { score, reason } = clampScore(
    await scorer.score(received, details.expected, {
      input: details.input ?? "",
      ...(details.metadata !== undefined && { metadata: details.metadata }),
      toolCalls: details.toolCalls ?? [],
      ...(details.conversation !== undefined && { conversation: details.conversation }),
    }),
  );
  const met = score >= min;
  const because = reason === undefined ? "" : ` (${reason})`;
  record(this, {
    name: scorer.name,
    score,
    pass: outcome(this, met),
    ...(!met && { detail: `below ${min}${because}` }),
  });
  return {
    pass: met,
    message: () => `${scorer.name} scored ${score}, ${met ? "at least" : "below"} ${min}${because}`,
  };
}

/** Pass to `expect.extend`. See {@link EvalMatchers} for what each one asserts. */
export const evalMatchers = { toMeetEvalThresholds, toScoreAtLeast };

/** Options for {@link EvalReporter}. */
export interface EvalReporterOptions {
  /** Also write every score to this file, as a JSON array. Directories are created. */
  readonly outputFile?: string;
}

/** The parts of vitest's reported module used here. */
interface ReportedModule {
  readonly children: {
    allTests(): Iterable<{ readonly fullName: string; meta(): object }>;
  };
}

/** A score, with the test that recorded it. */
type ReportedEval = RecordedEval & { readonly test: string };

function scoresOf(modules: ReadonlyArray<ReportedModule>): ReportedEval[] {
  return modules.flatMap((module) =>
    [...module.children.allTests()].flatMap((test) => {
      const entries = (test.meta() as Record<string, RecordedEval[] | undefined>)[META_KEY] ?? [];
      // A judge's reason can quote what the agent said, and the report outlives the run.
      return entries.map((entry) => ({
        test: test.fullName,
        ...entry,
        ...(entry.detail !== undefined && { detail: redactSecrets(entry.detail) }),
      }));
    }),
  );
}

function lineOf(entry: ReportedEval, width: number): string {
  const perScorer = Object.entries(entry.perScorer ?? {}).map(([k, v]) => `${k}=${v.toFixed(2)}`);
  const rest = [...perScorer, ...(entry.detail === undefined ? [] : [entry.detail])].join("  ");
  const head = `${entry.pass ? "ok " : "low"}  ${entry.name.padEnd(width)}  ${entry.score.toFixed(2)}`;
  return `   ${head}  ${rest}`.trimEnd();
}

/**
 * A vitest reporter that prints the scores the eval matchers saw, after the run. It prints nothing
 * when no test used a matcher. Add it next to `"default"`, which it does not replace.
 */
export class EvalReporter {
  private print: (text: string) => void = () => undefined;

  constructor(private readonly options: EvalReporterOptions = {}) {}

  /** Vitest calls this before the run; its logger is where a reporter writes. */
  onInit(vitest: { readonly logger: { log(...parts: unknown[]): void } }): void {
    this.print = (text) => vitest.logger.log(text);
  }

  onTestRunEnd(modules: ReadonlyArray<ReportedModule>): void {
    const scores = scoresOf(modules);
    const { outputFile } = this.options;
    if (outputFile !== undefined) {
      mkdirSync(dirname(outputFile), { recursive: true });
      writeFileSync(outputFile, `${JSON.stringify(scores, null, 2)}\n`);
    }
    if (scores.length === 0) return;
    const width = Math.max(...scores.map((s) => s.name.length));
    this.print(`\n Eval scores\n${scores.map((s) => lineOf(s, width)).join("\n")}\n`);
  }
}
