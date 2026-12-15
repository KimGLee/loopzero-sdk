/**
 * Runs the processors that shape a model request (`Processor.processRequest`). They work on a copy:
 * the transcript the loop keeps, persists and resumes from stays whole.
 *
 * Internal module, not part of the public API.
 */

import type {
  Processor,
  RequestCompletion,
  RequestMessage,
  RequestProcessorContext,
} from "../../types/processors.js";
import type { LlmMessage, LlmSystemBlock } from "../llm/types.js";
import { resolveCompressionModel } from "../runtime/compression/compression-model-registry.js";
import { reportViolation } from "../runtime/processors/run-processors.js";
import type { LoopContext } from "./loop-context-init.js";
import { pruneToolResultsForRequest } from "./prune-tool-results.js";
import type { AgentLoopInputs } from "./types.js";
import { accumulateUsage, trackTurnUsage } from "./usage-and-cost.js";

/** Anthropic takes four cache marks in a request, and the configured prompt has one. */
const MAX_MARKED_BLOCKS = 3;

/** What one model call sends: the messages, and the blocks that follow the system prompt. */
export interface ProcessedRequest {
  messages: LlmMessage[];
  systemBlocks: LlmSystemBlock[];
}

/** Aged tool results are pruned first, so a processor sees what the model would see. */
export async function processRequest(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
): Promise<ProcessedRequest> {
  let messages = pruneToolResultsForRequest(ctx.messages, inputs.pruneToolResults);
  const systemBlocks: LlmSystemBlock[] = [];
  for (const processor of inputs.requestProcessors ?? []) {
    const result = await processor.processRequest?.(contextFor(processor, messages, inputs, ctx));
    if (result?.messages !== undefined) messages = result.messages as LlmMessage[];
    if (result?.system !== undefined && result.system.length > 0) {
      systemBlocks.push({
        text: result.system,
        cacheable: systemBlocks.length < MAX_MARKED_BLOCKS,
      });
    }
  }
  return { messages, systemBlocks };
}

function contextFor(
  processor: Processor,
  messages: readonly LlmMessage[],
  inputs: AgentLoopInputs,
  ctx: LoopContext,
): RequestProcessorContext {
  return {
    messages: messages as readonly RequestMessage[],
    agentId: inputs.agentId,
    runId: inputs.runId,
    ...(inputs.signal !== undefined ? { signal: inputs.signal } : {}),
    complete: (completion) => complete(completion, inputs, ctx),
    warn: (message, detail) => reportViolation(processor, message, detail),
  };
}

/** One call to the run's provider, outside the conversation, counted in the run's usage. */
async function complete(
  { system, prompt, model = "auto" }: RequestCompletion,
  inputs: AgentLoopInputs,
  ctx: LoopContext,
): Promise<string> {
  const id = model === "auto" ? cheaperModel(inputs) : model;
  const stream = inputs.llm.stream(
    { model: id, system, messages: [{ role: "user", content: [{ type: "text", text: prompt }] }] },
    inputs.signal ?? new AbortController().signal,
  );
  let step = await stream.next();
  while (step.done !== true) {
    if (step.value.type === "error") throw new Error(step.value.message);
    step = await stream.next();
  }
  accumulateUsage(ctx.usage, step.value);
  trackTurnUsage(inputs.budgetTracker, step.value, id);
  return step.value.text;
}

/** The cheaper model of the same family, or the run's own when the registry has none for it. */
function cheaperModel(inputs: AgentLoopInputs): string {
  const own = inputs.model.id ?? "auto";
  const prefix = `${inputs.providerName ?? inputs.llm.name}/`;
  try {
    const resolved = resolveCompressionModel(own.startsWith(prefix) ? own : `${prefix}${own}`);
    return resolved.startsWith(prefix) ? resolved.slice(prefix.length) : resolved;
  } catch {
    return own;
  }
}
