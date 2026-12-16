/**
 * The tokens an eval row used. A provider that reports no usage leaves both fields out.
 *
 * Internal module, not part of the public API.
 */

import type { EvalRowResult } from "../../types/eval.js";
import type { RunResult } from "../../types/run.js";

export type RowTokens = { -readonly [K in "tokensIn" | "tokensOut"]?: EvalRowResult[K] };

export function tokensOf({ usage }: Pick<RunResult, "usage">): RowTokens {
  return usage === undefined ? {} : { tokensIn: usage.inputTokens, tokensOut: usage.outputTokens };
}

export function addTokens(a: RowTokens, b: RowTokens = {}): RowTokens {
  if (a.tokensIn === undefined) return b;
  if (b.tokensIn === undefined) return a;
  return {
    tokensIn: a.tokensIn + b.tokensIn,
    tokensOut: (a.tokensOut ?? 0) + (b.tokensOut ?? 0),
  };
}
