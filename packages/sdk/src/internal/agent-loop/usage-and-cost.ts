/**
 * Usage + cost helpers extracted from `loop.ts` (ADRs D376/D377).
 *
 * - `accumulateUsage(usage, llmOutput)` — merge a single LLM turn's 5-bucket
 *   token counts into the per-loop {@link UsageAccumulator}. Early-returns
 *   when no bucket was populated (avoids spurious zero-step entries on
 *   pure-error turns).
 * - `computeUsageCost(inputs, usage)` — resolve provider+model from the
 *   `model.id` prefix (with LlmClient.name fallback) and run the pricing
 *   registry lookup to produce the matching `CostBreakdown`. Returns
 *   `undefined` for the `auto` sentinel model.
 *
 * Internal module, not part of the public API.
 */

import type { BudgetTracker, BudgetUsageEvent } from "../../types/budget-tracker.js";
import type { CostBreakdown, TokenUsage } from "../../types/usage.js";
import { computeCost } from "../budget/compute-cost.js";
import type { UsageAccumulator } from "../budget/usage-accumulator.js";
import { diagFailure } from "../diagnostics.js";
import { parseModelId } from "../llm/model-identifier.js";
import type { ReportedCostKind } from "../llm/types.js";
import type { AgentLoopInputs } from "./types.js";

export interface LlmTurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  reportedCostUsd?: number;
  reportedCostKind?: ReportedCostKind;
}

export function accumulateUsage(usage: UsageAccumulator, turn: LlmTurnUsage): void {
  // D376: even errored turns may have surfaced partial usage; record them
  // when present so partial-failure runs still expose what was spent.
  const hasAnyToken =
    turn.inputTokens !== undefined ||
    turn.outputTokens !== undefined ||
    turn.cacheReadTokens !== undefined ||
    turn.cacheWriteTokens !== undefined ||
    turn.reasoningTokens !== undefined;
  if (!hasAnyToken) return;
  usage.add({
    inputTokens: turn.inputTokens,
    outputTokens: turn.outputTokens,
    cacheReadTokens: turn.cacheReadTokens,
    cacheWriteTokens: turn.cacheWriteTokens,
    reasoningTokens: turn.reasoningTokens,
    ...(turn.reportedCostUsd === undefined ? {} : { reportedCostUsd: turn.reportedCostUsd }),
    ...(turn.reportedCostKind === undefined ? {} : { reportedCostKind: turn.reportedCostKind }),
  });
}

/**
 * Report one turn's tokens to the run's BudgetTracker. `inputTokens` is the uncached slice on every
 * client; the two cache buckets go out as their own events so a USD tracker can price them at their
 * own rates, and a token tracker still sums the whole prompt (F-dom-5).
 */
export function trackTurnUsage(
  tracker: BudgetTracker | undefined,
  llmOutput: LlmTurnUsage,
  model: string,
): void {
  if (tracker === undefined) return;
  trackEvent(tracker, { tokens: llmOutput.inputTokens ?? 0, model, type: "input" });
  trackEvent(tracker, { tokens: llmOutput.cacheReadTokens ?? 0, model, type: "cache_read" });
  trackEvent(tracker, { tokens: llmOutput.cacheWriteTokens ?? 0, model, type: "cache_write" });
  trackEvent(tracker, { tokens: llmOutput.outputTokens ?? 0, model, type: "output" });
}

/**
 * Hand one non-empty event to the tracker. A consumer tracker that throws, against its contract,
 * neither ends the turn nor costs the other event its call; the budget then undercounts, so say so.
 */
function trackEvent(tracker: BudgetTracker, event: BudgetUsageEvent): void {
  if (event.tokens <= 0) return;
  try {
    tracker.track(event);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    diagFailure(
      `[loopzero-sdk] BudgetTracker.track threw (type=${event.type}, model=${event.model}, tokens=${event.tokens}): ${why}`,
    );
  }
}

const MICROCENT = 1e6;

/**
 * The run's cost as the provider reported it, when every request reported one; `undefined`
 * otherwise, and the price snapshot decides. A billed figure (OpenRouter's `usage.cost`, #57) is
 * `actual`; a figure the provider only computed (a `usage.cost` on the Anthropic wire) is
 * `estimated` / `provider_reported`, and one such request makes the whole run read that way.
 */
export function reportedUsageCost(
  reportedUsd: number | undefined,
  kind: ReportedCostKind = "billed",
): CostBreakdown | undefined {
  if (reportedUsd === undefined) return undefined;
  const billed = kind === "billed";
  return {
    amountUsd: Math.round(reportedUsd * MICROCENT) / MICROCENT,
    status: billed ? "actual" : "estimated",
    currency: "USD",
    source: billed ? "openrouter_api" : "provider_reported",
    pricingVersion: undefined,
  };
}

export function computeUsageCost(
  inputs: AgentLoopInputs,
  usage: TokenUsage,
): CostBreakdown | undefined {
  const modelId = inputs.model.id;
  if (modelId === undefined || modelId === "auto") return undefined;
  // Prefer the `provider/model` prefix on the model id (e.g.,
  // `anthropic/claude-opus-4-7`, `openai/gpt-4o-mini`). Fall back to the
  // LlmClient name (e.g., "openai" for OpenRouter passthrough). The pricing
  // registry's lookup chain (D376/EC-2) handles the openrouter-prefix and
  // date-suffix variants downstream.
  const parsed = parseModelId(modelId);
  const provider = parsed.provider ?? inputs.llm.name;
  const model = parsed.provider !== undefined ? parsed.name : modelId;
  return computeCost({ provider, model, usage });
}
