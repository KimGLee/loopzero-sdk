/**
 * Observational memory: when the messages of a conversation pass a size, the older ones are
 * rewritten as dated observations that take their place in the prompt. The originals stay readable
 * through the `recall` tool.
 *
 * Public from the `loopzero-sdk-memory/observational` sub-path.
 */
import {
  ConfigurationError,
  type CustomTool,
  type ProcessedRequestParts,
  type Processor,
  type RequestMessage,
  type RequestProcessorContext,
  Security,
} from "loopzero-sdk";
import { estimateTokens } from "loopzero-sdk/compaction";
import {
  OBSERVER_SYSTEM,
  observationBlock,
  observerPrompt,
  REFLECTION_LEVEL_COUNT,
  reflectorSystem,
  rendered,
} from "./internal/observational/prompts.js";
import {
  type ArchivedTurn,
  createInMemoryObservationStore,
  type Observation,
  type ObservationRecord,
  type ObservationStore,
} from "./internal/observational/stores.js";
import {
  firstUnobserved,
  holdsSignedThinking,
  observedUpTo,
  tailStart,
  tokensOf,
  turnsOf,
  unobservedFrom,
} from "./internal/observational/transcript.js";

export {
  type ArchivedTurn,
  createFileObservationStore,
  createInMemoryObservationStore,
  type Observation,
  type ObservationRecord,
  type ObservationStore,
} from "./internal/observational/stores.js";
export type { ObservedTurn, ObservedUpTo } from "./internal/observational/transcript.js";

const RECALL_TOOL = "recall";
const DEFAULT_PAGE = 20;
const MAX_PAGE = 100;

/** The share of `messageTokens` that stays as it was said when older messages are observed. */
const KEPT_SHARE = 0.2;

/** Options of {@link createObservationalMemory}. */
export interface ObservationalMemoryOptions {
  /**
   * The model that observes, an id of the agent's own provider. `"auto"` (the default) is a cheaper
   * model of the same family, or the agent's model when the SDK knows no cheaper one.
   */
  model?: string;
  /** Observe the older messages once the ones not yet observed pass this many tokens. */
  messageTokens: number;
  /** Condense the observations once they pass this many tokens. */
  observationTokens: number;
  /** Default: in this process only, so a restart observes the conversation again. */
  store?: ObservationStore;
  /**
   * The observer or the reflector failed. The request goes out with the messages as they are, and
   * the next call tries again.
   */
  onError?: (error: Error) => void;
  /** The clock that dates observations. Default: the system's. */
  now?: () => Date;
}

/** The two halves of observational memory. Give both to the agent. */
export interface ObservationalMemory {
  /** For `AgentOptions.inputProcessors`. */
  processor: Processor;
  /** For `AgentOptions.tools`: reads back the original messages, a page at a time. */
  recall: CustomTool;
}

function positive(name: string, value: number): number {
  if (Number.isInteger(value) && value > 0) return value;
  throw new ConfigurationError(
    `createObservationalMemory: ${name} must be a positive integer, got ${value}`,
    { code: "invalid_observational_memory" },
  );
}

function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

const NOTHING: ObservationRecord = {
  observations: [],
  observed: { parts: 0, lastPart: "" },
  turns: 0,
};

/** One memory may serve many agents: each conversation is kept under its agent's id. */
export function createObservationalMemory(
  options: ObservationalMemoryOptions,
): ObservationalMemory {
  const { store = createInMemoryObservationStore(), model = "auto" } = options;
  const messageTokens = positive("messageTokens", options.messageTokens);
  const observationTokens = positive("observationTokens", options.observationTokens);
  const now = options.now ?? (() => new Date());

  async function ask(
    ctx: RequestProcessorContext,
    system: string,
    prompt: string,
  ): Promise<string> {
    const answer = (await ctx.complete({ system, prompt, model })).trim();
    if (answer === "") throw new Error("the observing model answered with no text");
    return answer;
  }

  /** Harder at each level, until they fit. What the hardest one gives is kept. */
  async function reflect(
    ctx: RequestProcessorContext,
    observations: Observation[],
  ): Promise<Observation[]> {
    const prompt = rendered(observations);
    if (estimateTokens(prompt) <= observationTokens) return observations;
    let text = "";
    let level = 0;
    do {
      level += 1;
      text = await ask(ctx, reflectorSystem(level, observationTokens), prompt);
    } while (estimateTokens(text) > observationTokens && level < REFLECTION_LEVEL_COUNT);
    return [{ at: now().toISOString(), text, level }];
  }

  async function observe(
    ctx: RequestProcessorContext,
    record: ObservationRecord,
    start: number,
    end: number,
  ): Promise<ObservationRecord> {
    const said = turnsOf(ctx.messages.slice(start, end)).map(({ role, text }) => ({
      role,
      text: Security.redact(text),
    }));
    const text = await ask(ctx, OBSERVER_SYSTEM, observerPrompt(record.observations, said));
    const at = now().toISOString();
    const observations = await reflect(ctx, [...record.observations, { at, text, level: 0 }]);
    const turns = said.map((turn, offset) => ({ ...turn, index: record.turns + offset, at }));
    await store.archive(ctx.agentId, turns);
    const next = {
      observations,
      observed: observedUpTo(ctx.messages, end),
      turns: record.turns + turns.length,
    };
    await store.save(ctx.agentId, next);
    return next;
  }

  /** Where the part to observe now ends, or `start` when there is nothing to observe. */
  function observableEnd(messages: readonly RequestMessage[], start: number): number {
    const fresh = messages.slice(start);
    if (tokensOf(fresh) <= messageTokens || holdsSignedThinking(fresh)) return start;
    return start + tailStart(fresh, Math.floor(messageTokens * KEPT_SHARE));
  }

  async function processRequest(
    ctx: RequestProcessorContext,
  ): Promise<ProcessedRequestParts | undefined> {
    let record = (await store.load(ctx.agentId)) ?? NOTHING;
    let start = firstUnobserved(ctx.messages, record.observed);
    const end = observableEnd(ctx.messages, start);
    if (end > start) {
      try {
        record = await observe(ctx, record, start, end);
        start = end;
      } catch (cause) {
        const error = asError(cause);
        ctx.warn(`observational memory: ${error.message}`, error);
        options.onError?.(error);
      }
    }
    if (record.observations.length === 0) return undefined;
    return {
      messages: unobservedFrom(ctx.messages, start),
      system: observationBlock(record.observations, RECALL_TOOL),
    };
  }

  async function page(input: Record<string, unknown>, conversationId: string): Promise<string> {
    const before = input.before === undefined ? Number.MAX_SAFE_INTEGER : Number(input.before);
    if (!Number.isInteger(before) || before < 0) {
      throw new Error("before must be a cursor from an earlier answer");
    }
    const asked = typeof input.limit === "number" ? Math.floor(input.limit) : DEFAULT_PAGE;
    const limit = Math.min(Math.max(asked, 1), MAX_PAGE);
    const messages: ArchivedTurn[] = await store.page(conversationId, before, limit);
    const oldest = messages[0]?.index ?? 0;
    return JSON.stringify({ messages, before: oldest > 0 ? oldest : null });
  }

  return {
    processor: { id: "observational-memory", processRequest },
    recall: {
      name: RECALL_TOOL,
      description:
        "Read the original messages of this conversation that observations replaced. Returns the newest page, oldest message first, and a `before` cursor: pass it to get the page before. `before: null` means there is nothing older.",
      inputSchema: {
        type: "object",
        properties: {
          before: { type: "integer", description: "The cursor of an earlier answer." },
          limit: { type: "integer", description: `Messages per page, at most ${MAX_PAGE}.` },
        },
      },
      handler: (input, ctx) => {
        if (ctx?.threadId === undefined) throw new Error("recall needs the agent's conversation");
        return page(input, ctx.threadId);
      },
    },
  };
}
