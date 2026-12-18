import { AgentRunError } from "../../errors.js";
import type { SDKMessage } from "../../types/messages.js";
import type { DeferredToolCall } from "../../types/run.js";
import { IterationBudget } from "../budget/tracker/budget.js";
import type { LlmContentPart, LlmThinkingPart, LlmToolCallPart } from "../llm/types.js";
import { safeCall } from "../runtime/system-prompt/safe-call.js";
import { validateResponse } from "../runtime/validation/validate-response.js";
import { genAiModelAttributes } from "../telemetry/gen-ai-attributes.js";
import { evaluateBudgetGate } from "./budget-gate.js";
import { firstDoomLoopVerdict } from "./doom-loop-tracker.js";
import { initLoopContext, type LoopContext } from "./loop-context-init.js";
import { finalizeLoopOutput, runUsageAndCost, type SendSpan } from "./loop-finalize.js";
import { type LlmTurnOutput, registerLoopError, streamLlmTurn } from "./loop-llm-stream.js";
import { applyResume } from "./loop-resume.js";
import { recordThinkingOnSilentToolRound, thinkingStep } from "./loop-thinking-steps.js";
import {
  buildToolSteps,
  endRunOnDeferredCalls,
  guardAndTransformToolResults,
  projectToolContextMessages,
  terminalToolReply,
} from "./loop-tool-steps.js";
import { buildAssistantEvent, buildAssistantTurn } from "./message-builders.js";
import { processOutputText, showErroredRoundText } from "./output-processing.js";
import { dispatchTools, type ResolvedTool } from "./tool-dispatch.js";
import type { AgentLoopInputs, AgentLoopOutput } from "./types.js";
import { accumulateUsage, trackTurnUsage } from "./usage-and-cost.js";

/**
 * The real agent loop. Given an LLM client, MCP clients, hooks, and a shell
 * runner, it drives the LLM-tool-LLM cycle until the model stops. All
 * intermediate states surface as `SDKMessage` events so the caller can
 * stream them through `Run.stream()`.
 *
 * @internal
 */

export type { AgentLoopInputs, AgentLoopOutput } from "./types.js";

/** T2.1 (ADR D93) — maximum number of bailout-nudge user messages to inject. */
const MAX_NUDGE_ATTEMPTS = 2;

/** M1-4 — maximum number of `stop`-hook feedback re-prompts (reflection ceiling), mirroring MAX_NUDGE_ATTEMPTS. */
export const MAX_STOP_FEEDBACK_ATTEMPTS = 2;

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: what remains is the round trip itself — context build, LLM turn, tool dispatch, stop condition — deliberately co-located so the streaming contract reads linearly. The post-loop tail this used to cover (termination diagnosis, span stamping, usage/cost, memory flush) moved to finalizeLoopOutput: none of it runs during a turn, so it was never part of what this argues for. Measured 2026-09-01: 57 -> 34 cognitive, 123 -> 70 lines.
export async function runAgentLoop(inputs: AgentLoopInputs): Promise<AgentLoopOutput> {
  const sendSpan = openSendSpan(inputs);
  if (sendSpan !== undefined && inputs.telemetry?.includeContent === true) {
    sendSpan.addEvent("prompt", { content: inputs.userMessage });
  }
  let ctxRef: LoopContext | undefined;
  try {
    const ctx = await initLoopContext(inputs);
    ctxRef = ctx;
    // M3 #64 — expose the run span so child spans nest under it.
    ctx.sendSpan = sendSpan;
    // #65 — on_session_start hook (previously dead) fires once per run.
    await inputs.pluginManager?.runOnSessionStartHooks({
      agentId: inputs.agentId,
      runId: inputs.runId,
    });
    insertInjectedMessages(ctx, inputs.pluginManager?.takeInjectedMessages());
    await applyResume(inputs, ctx);
    const budget =
      inputs.budget ?? new IterationBudget({ maxIterations: inputs.maxIterations ?? 8 });
    // M1-2 (T2.2): track the last turn's decision so we can tell a clean
    // `done` finish from a silent truncation at the iteration ceiling.
    let lastTurnDecision: "continue" | "done" | "error" | undefined;
    while (budget.shouldContinue()) {
      injectSteered(ctx, inputs.steerQueue?.drain());
      if (inputs.budgetTracker !== undefined) {
        // Fail-CLOSED gate: a tracker that throws denies the iteration
        // instead of silently proceeding past budget (arch-review L1).
        const decision = evaluateBudgetGate(inputs.budgetTracker);
        if (decision.allowed === false) {
          ctx.finalStatus = "error";
          if (decision.detail !== undefined) {
            ctx.error = {
              message: decision.detail,
              code: decision.reason ?? "budget",
              ...(decision.cause !== undefined ? { cause: decision.cause } : {}),
            };
          }
          // M1-2 (T2.2): a pluggable tracker denying on its iteration ceiling is
          // the same "hit the iteration limit" event as the legacy IterationBudget
          // exhausting below — surface the same signal so a caller using
          // createCounterBudgetTracker({maxIterations}) detects it consistently.
          if (decision.reason === "iteration_limit") {
            ctx.stoppedAtIterationLimit = true;
          }
          break;
        }
      }
      const usingGrace = budget.remaining <= 0 && !budget.graceCallUsed;
      if (usingGrace) budget.useGraceCall();
      const decision = await runIteration(inputs, ctx);
      lastTurnDecision = decision;
      if (decision === "done") {
        // #160 - an output processor blocked a text: the run is over, a steered message included.
        if (ctx.tripwire !== undefined) break;
        // A steered message that landed during the final call keeps the run going; otherwise the
        // queue closes in the same tick, so nothing can slip in between.
        const late = inputs.steerQueue?.drainOrClose() ?? [];
        if (late.length === 0) break;
        injectSteered(ctx, late);
        budget.consume();
        continue;
      }
      if (decision === "error") {
        // A turn that failed because the caller aborted its own signal was stopped on request: it
        // ends as cancelled, the status the RunStatus contract gives a cancel, not as a codeless error.
        ctx.finalStatus = inputs.signal?.aborted === true ? "cancelled" : "error";
        break;
      }
      budget.consume();
      // M1-1: advance the pluggable tracker's iteration counter once per turn
      // so trackers gating on maxIterations actually halt (the counter was dead
      // because nothing called this). Optional + non-throwing per the contract.
      inputs.budgetTracker?.nextIteration?.();
      // #58 — after a completed turn, stop before starting a new one if the run
      // was cancelled mid-round. The first turn always runs (its own abort UX,
      // "[aborted]", is produced inside runIteration); this only prevents a NEW
      // LLM turn after a cancel lands. The terminal status is `"cancelled"` so a
      // caller can distinguish a cancel from a clean finish (RunStatus contract).
      if (inputs.signal?.aborted === true) {
        ctx.finalStatus = "cancelled";
        break;
      }
    }
    return await finalizeLoopOutput(inputs, ctx, budget, sendSpan, lastTurnDecision);
  } finally {
    // #65 — on_session_end hook (previously dead) fires once per run, even on error.
    await inputs.pluginManager?.runOnSessionEndHooks({
      agentId: inputs.agentId,
      runId: inputs.runId,
      ...runUsageAndCost(inputs, ctxRef),
    });
    if (
      ctxRef !== undefined &&
      ctxRef.memoryProviderHandle !== undefined &&
      inputs.memoryProvider !== undefined
    ) {
      try {
        await inputs.memoryProvider.dispose(ctxRef.memoryProviderHandle);
      } catch (cause) {
        // Still swallowed, per the same contract: dispose MUST be non-throwing on the hot path.
        // Recorded rather than discarded, for the same reason as the sync failure above — the span
        // is live here and a provider that fails to release its handles every run is otherwise
        // invisible to the operator.
        sendSpan?.addEvent("memory.dispose.failed", {
          message: cause instanceof Error ? cause.message : String(cause),
        });
      }
    }
    // A span the caller opened is the caller's to end, after its post-run work.
    if (inputs.sendSpan === undefined) sendSpan?.end();
  }
}

/** The `agent.send` span of this run: the caller's when it opened one, else a new one. */
function openSendSpan(inputs: AgentLoopInputs): SendSpan {
  const attributes = {
    agentId: inputs.agentId,
    runId: inputs.runId,
    "model.id": inputs.model.id ?? "auto",
    ...genAiModelAttributes(
      "invoke_agent",
      inputs.model.id,
      inputs.providerName ?? inputs.llm.name,
    ),
  };
  if (inputs.sendSpan === undefined) return inputs.telemetry?.startSpan("agent.send", attributes);
  inputs.sendSpan.setAttributes(attributes);
  return inputs.sendSpan;
}

/**
 * Everything `runAgentLoop` does AFTER its last turn: diagnose why the loop ended, stamp the span,
 * total usage and cost, flush the memory provider, and shape the output.
 *
 * Extracted because the biome-ignore on `runAgentLoop` argues that context build, LLM round trip,
 * tool dispatch, stop condition and span lifecycle stay co-located so the streaming contract reads
 * linearly — and that argument, which has real force, covers none of this. None of it runs during a
 * turn, and removing it takes roughly 55 of the function's 123 lines and 12 of its decision points
 * out of the narrative the ignore defends, without moving a single branch of the round trip.
 */
async function emitAssistantTextStep(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
  text: string,
  thinking: LlmThinkingPart | undefined,
): Promise<void> {
  ctx.events.push(buildAssistantEvent(inputs, text));
  // loopzero#122 — thinking and text belong to ONE assistant message. Anthropic requires the
  // thinking block to come first in the message it belongs to, and `mapAgentTurn` folds one
  // conversation turn into one assistant record — so they must share a turn, in this order.
  const steps: import("../../types/conversation.js").ConversationStep[] = [
    ...(thinking !== undefined ? [thinkingStep(thinking)] : []),
    { type: "assistantMessage" as const, message: { text } },
  ];
  ctx.conversation.push({ type: "agentConversationTurn", turn: { steps } });
  ctx.finalText = text;
  if (inputs.onStep === undefined) return;
  const cb = inputs.onStep;
  await safeCall(
    () => cb({ step: { type: "assistantMessage", message: { text } } }),
    undefined,
    "SendOptions.onStep",
  );
}

function pushToolConversationSteps(
  ctx: LoopContext,
  calls: LlmToolCallPart[],
  results: LlmContentPart[],
): void {
  const steps = buildToolSteps(calls, results);
  if (steps.length > 0) {
    ctx.conversation.push({ type: "agentConversationTurn", turn: { steps } });
  }
}

function handleToolErrorContinuation(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
  toolResults: LlmContentPart[],
): "continue" | "error" {
  const hasError = toolResults.some((part) => part.type === "tool_result" && part.isError === true);
  if (hasError) {
    ctx._consecutiveToolErrors = (ctx._consecutiveToolErrors ?? 0) + 1;
    const cap = (inputs as { maxConsecutiveToolErrors?: number }).maxConsecutiveToolErrors ?? 3;
    if (ctx._consecutiveToolErrors < cap) return "continue";
    // The run ends as an error, so it says why: `RunResult.error` is promised for every error run,
    // and `throwOnError` rejects only with the typed cause.
    const last = lastToolErrorText(toolResults);
    registerLoopError(
      ctx,
      new AgentRunError(
        `Run stopped after ${cap} consecutive rounds of failed tool calls. Last failure: ${last}`,
        { code: "tool_runtime_error" },
      ),
    );
    return "error";
  }
  ctx._consecutiveToolErrors = 0;
  return "continue";
}

function lastToolErrorText(toolResults: LlmContentPart[]): string {
  const failed = toolResults.findLast(
    (part) => part.type === "tool_result" && part.isError === true,
  );
  const content = failed?.type === "tool_result" ? failed.content : undefined;
  if (typeof content === "string") return content;
  const text = (content ?? []).flatMap((block) => (block.type === "text" ? [block.text] : []));
  return text.length > 0 ? text.join("\n") : "(no message)";
}

function shouldNudgeAndContinue(ctx: LoopContext, llmOutput: LlmTurnOutput): boolean {
  if (ctx.nudgeAttempts >= MAX_NUDGE_ATTEMPTS) return false;
  const validation = validateResponse({
    content: llmOutput.text,
    toolCalls: llmOutput.toolCalls,
  });
  if (validation.ok) return false;
  ctx.nudgeAttempts += 1;
  ctx.messages.push({
    role: "user",
    content: [
      {
        type: "text",
        text: "Please continue your previous answer or provide a final answer.",
      },
    ],
  });
  return true;
}

/**
 * M1-4 — fire the file-based `stop` hook at the clean-finish terminal and, when a
 * hook returns `decision:"feedback"`, push that feedback as a `user` re-prompt and
 * continue the loop (a bounded reflection ladder). Returns `true` to re-prompt,
 * `false` to finish.
 *
 * The hook is ALWAYS fired on a clean finish (so an observer `stop` hook sees
 * every terminal, even once the re-prompt ceiling is reached). `decision:"deny"`
 * is authoritative regardless of hook ordering (`result.blocked`) → finish.
 * Re-prompting is bounded by `MAX_STOP_FEEDBACK_ATTEMPTS` (ADR D3); `allow`/
 * `deny`/no-hook all finish (ADR D2). Reuses the existing `HooksExecutor` (ADR D4).
 *
 * @internal
 */
export async function reflectAfterStop(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
): Promise<boolean> {
  // Always fire `stop` on a clean finish — an observer hook must see the terminal
  // even at the re-prompt ceiling (the ceiling gates re-prompting, not firing).
  const result = await inputs.hooks.run({
    event: "stop",
    agentId: inputs.agentId,
    runId: inputs.runId,
  });
  // A `deny` short-circuits the executor (`blocked`) and is authoritative
  // regardless of hook ordering — a later feedback never overrides an earlier deny.
  if (result.blocked) return false;
  if (ctx.stopFeedbackAttempts >= MAX_STOP_FEEDBACK_ATTEMPTS) return false;
  const feedback = result.decisions.find(
    (d) => d.decision === "feedback" && (d.feedback ?? "").length > 0,
  )?.feedback;
  if (feedback === undefined) return false;
  ctx.stopFeedbackAttempts += 1;
  ctx.messages.push({ role: "user", content: [{ type: "text", text: feedback }] });
  return true;
}

/**
 * M1-4 — the clean-finish decision: nudge (incomplete answer) OR `stop`-hook
 * feedback re-prompt (both bounded) keep the loop going; otherwise finish.
 *
 * @internal
 */
async function finishOrReflect(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
  llmOutput: LlmTurnOutput,
): Promise<"continue" | "done"> {
  if (shouldNudgeAndContinue(ctx, llmOutput)) return "continue";
  if (await reflectAfterStop(inputs, ctx)) return "continue";
  ctx.finalStatus = "finished";
  return "done";
}

/**
 * A terminal tool (`CustomTool.endsRun`) answered: finish with its reply as the run's result. The
 * `stop` hook still fires, and its feedback can still re-prompt, as on any clean finish.
 *
 * @internal
 */
export async function endRunOnTerminalTool(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
  reply: string,
): Promise<"continue" | "done"> {
  if (await reflectAfterStop(inputs, ctx)) return "continue";
  const shown = await processOutputText(inputs, ctx, reply, { releaseDelta: false });
  if (shown === undefined) return "done";
  ctx.finalText = shown;
  ctx.finalStatus = "finished";
  return "done";
}

/** Append steered texts to the transcript as user messages for the next LLM call. */
function injectSteered(ctx: LoopContext, texts: readonly string[] | undefined): void {
  if (texts === undefined) return;
  for (const text of texts) ctx.messages.push({ role: "user", content: [{ type: "text", text }] });
}

async function runIteration(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
): Promise<"continue" | "done" | "error"> {
  // #65 — pre/post_llm_call hooks (previously dead) fire around each LLM turn.
  const hookCtx = { agentId: inputs.agentId, runId: inputs.runId };
  await inputs.pluginManager?.runPreLlmCallHooks(hookCtx);
  const llmOutput = await streamLlmTurn(inputs, ctx);
  await inputs.pluginManager?.runPostLlmCallHooks(hookCtx);
  accumulateUsage(ctx.usage, llmOutput);
  // The last round that named a tier is the run's answer: a later downgrade must show.
  if (llmOutput.servedServiceTier !== undefined)
    ctx.servedServiceTier = llmOutput.servedServiceTier;
  trackTurnUsage(inputs.budgetTracker, llmOutput, inputs.model.id ?? "auto");
  return continueOrTerminate(inputs, ctx, llmOutput);
}

/** #65 — apply the transform_llm_output hook fold (no-op when no plugin manager). */
async function transformLlmOutputText(
  inputs: AgentLoopInputs,
  text: string,
  ctx: { agentId: string; runId: string },
): Promise<string> {
  return inputs.pluginManager !== undefined
    ? inputs.pluginManager.runTransformLlmOutputHooks(text, ctx)
    : text;
}

/** Sliding-window doom-loop guard: calls the window denies are not executed and get a blocked
 *  tool result (decided in model order, before dispatch); the rest dispatch as usual. */
async function dispatchWithWindowGuard(
  ctx: LoopContext,
  inputs: AgentLoopInputs,
  calls: LlmToolCallPart[],
  dispatchArgs: [
    ResolvedTool[],
    SDKMessage[],
    Parameters<typeof dispatchTools>[4],
    DeferredToolCall[],
  ],
): Promise<LlmContentPart[]> {
  const [tools, events, span, deferredSink] = dispatchArgs;
  const blocks = calls.map((c) => ctx.doomLoop?.checkWindow(c));
  if (blocks.every((b) => b === undefined))
    return dispatchTools(inputs, tools, calls, events, span, deferredSink);
  const allowed = calls.filter((_, i) => blocks[i] === undefined);
  const ran = await dispatchTools(inputs, tools, allowed, events, span, deferredSink);
  let next = 0;
  return calls.map((c, i): LlmContentPart => {
    const message = blocks[i];
    if (message === undefined) return ran[next++] as LlmContentPart;
    return { type: "tool_result", toolUseId: c.id, content: message };
  });
}

export async function continueOrTerminate(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
  llmOutput: LlmTurnOutput,
): Promise<"continue" | "done" | "error"> {
  if (llmOutput.errored) {
    await showErroredRoundText(inputs, ctx, llmOutput.text);
    return "error";
  }
  const tCtx = { agentId: inputs.agentId, runId: inputs.runId };
  // #65 — apply `transform_llm_output` ONCE, up front, so the transformed text
  // reaches the user-visible step + finalText + the message history, on final
  // text turns as well as tool-call turns (previously it ran only in the
  // tool_use branch and only into message history, never touching what the
  // caller actually receives).
  const transformed =
    llmOutput.text.length > 0
      ? await transformLlmOutputText(inputs, llmOutput.text, tCtx)
      : llmOutput.text;
  // #160 - the output processors run after the hook, so a guardrail judges the text as it would be
  // shown. Narration before a tool call passes through them too. A blocked text ends the run here,
  // before any tool of the round runs, and reaches no surface.
  const text = await processOutputText(inputs, ctx, transformed, { releaseDelta: true });
  if (text === undefined) return "done";
  // loopzero#122 — the round's block, consumed exactly once, on whichever path closes this round.
  const thinking = llmOutput.thinking;
  if (text.length > 0) {
    await emitAssistantTextStep(inputs, ctx, text, thinking);
  }
  if (llmOutput.stopReason !== "tool_use" || llmOutput.toolCalls.length === 0) {
    return finishOrReflect(inputs, ctx, llmOutput);
  }
  recordThinkingOnSilentToolRound(ctx, text, thinking);
  // loopzero#122 — and the REPLAY must carry it too: Anthropic verifies the signed block on the next
  // request, so an assistant turn that reaches the provider without it is rejected outright.
  ctx.messages.push(buildAssistantTurn(text, llmOutput.toolCalls, thinking));
  const deferredSink: DeferredToolCall[] = [];
  const rawResults = await dispatchWithWindowGuard(
    ctx,
    // SE12 — forward a read-only text projection of the transcript-so-far to tool
    // handlers via `ctx.messages` (consumed by defineSubAgent's messageFilter).
    { ...inputs, messages: projectToolContextMessages(ctx.messages) },
    llmOutput.toolCalls,
    // M3 #64 — nest tool.call spans under agent.send
    [ctx.tools, ctx.events, ctx.sendSpan, deferredSink],
  );
  if (deferredSink.length > 0) {
    return endRunOnDeferredCalls({
      inputs,
      ctx,
      calls: llmOutput.toolCalls,
      rawResults,
      deferred: deferredSink,
    });
  }
  const toolResults = await guardAndTransformToolResults(
    inputs,
    rawResults,
    tCtx,
    llmOutput.toolCalls,
  );
  ctx.messages.push({ role: "user", content: toolResults });
  if (inputs.onStep !== undefined) {
    const cb = inputs.onStep;
    // SE39 — emit toolCall AND the paired toolResult (was toolCall-only: an asymmetry vs the
    // ConversationStep union + Run.conversation()). Shared builder keeps the two surfaces in lock-step.
    for (const step of buildToolSteps(llmOutput.toolCalls, toolResults)) {
      await safeCall(() => cb({ step }), undefined, "SendOptions.onStep");
    }
  }
  pushToolConversationSteps(ctx, llmOutput.toolCalls, toolResults);
  return closeToolStep(inputs, ctx, llmOutput.toolCalls, toolResults);
}

/**
 * What a tool step that ran to the end decides: a terminal tool's success finishes the run, a
 * doom-loop verdict stops it, and otherwise the tool-error streak decides whether it goes on.
 */
async function closeToolStep(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
  toolCalls: LlmToolCallPart[],
  toolResults: LlmContentPart[],
): Promise<"continue" | "done" | "error"> {
  const terminal = terminalToolReply(ctx.tools, toolCalls, toolResults);
  if (terminal !== undefined) return endRunOnTerminalTool(inputs, ctx, terminal);
  if ((await inspectDoomLoop(inputs, ctx, toolCalls, toolResults)) === "stop") return "done";
  return handleToolErrorContinuation(inputs, ctx, toolResults);
}

/**
 * Doom-loop guard, inspected after each turn's tools dispatch (kept in lockstep with the pure
 * `firstDoomLoopVerdict` — see agent-loop/doom-loop-wiring.test.ts). A `hard` verdict emits the stop
 * message as the final assistant text, flags `ctx.stoppedByDoomLoop`, and stops the run (a controlled
 * `done`). A `soft` verdict injects a one-time guidance nudge (once per streak, by the `==softThreshold`
 * semantics) and continues. No tracker (`doomLoop: false`) ⇒ never fires. @internal
 */
async function inspectDoomLoop(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
  toolCalls: LlmToolCallPart[],
  toolResults: LlmContentPart[],
): Promise<"stop" | "continue"> {
  if (ctx.doomLoop === undefined) return "continue";
  const resultById = new Map<string, string>();
  for (const part of toolResults) {
    if (part.type === "tool_result") {
      resultById.set(part.toolUseId, JSON.stringify([part.content, part.isError === true]));
    }
  }
  const verdict = firstDoomLoopVerdict(
    ctx.doomLoop,
    toolCalls.map((c) => ({ name: c.name, input: c.input, result: resultById.get(c.id) })),
  );
  if (verdict.kind === "hard") {
    ctx.stoppedByDoomLoop = true;
    const message = await processOutputText(
      inputs,
      ctx,
      verdict.message ?? "Stopped: repeated identical tool calls made no progress.",
      { releaseDelta: false },
    );
    // The doom-loop stop message is the SDK's own text, not a model turn: it has no thinking.
    if (message !== undefined) await emitAssistantTextStep(inputs, ctx, message, undefined);
    return "stop";
  }
  if (verdict.kind === "soft") {
    ctx.messages.push({ role: "user", content: [{ type: "text", text: verdict.message ?? "" }] });
  }
  return "continue";
}

/** Re-export safeListTools for backward compatibility. @internal */
export { safeListTools } from "./loop-context-init.js";

/**
 * What plugins passed to `ctx.injectMessage` goes to the model with this turn, ahead of the
 * caller's message. It used to be stored and never read.
 */
function insertInjectedMessages(
  ctx: LoopContext,
  injected: ReadonlyArray<{ content: string; role: "user" | "system" }> | undefined,
): void {
  if (injected === undefined || injected.length === 0) return;
  const messages = injected.map(({ content, role }) => ({
    role,
    content: [{ type: "text" as const, text: content }],
  }));
  const last = ctx.messages.length - 1;
  const at = ctx.messages[last]?.role === "user" ? last : ctx.messages.length;
  ctx.messages.splice(at, 0, ...messages);
}
