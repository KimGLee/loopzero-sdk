/**
 * `AgentOptions.outputProcessors` on the fixture runtime (getloopscale/loopzero-sdk#160).
 *
 * A fixture run plays back a script written in advance, so its texts are processed before any of
 * them is shown: the run holds the script's events, and this puts them back with each assistant text
 * replaced by what the processors returned. The reply on `wait()` and the conversation the history is
 * written from get the same texts. A blocked text ends the script there: the events after it are
 * dropped, the run ends `cancelled` with the tripwire, and the `tripwire` run event is sent.
 *
 * The real runtime processes each round inside the agent loop instead
 * (`internal/agent-loop/output-processing.ts`).
 *
 * Internal module, not part of the public API.
 */

import type { ConversationStep, ConversationTurn } from "../../../types/conversation.js";
import type { SDKMessage } from "../../../types/messages.js";
import type { Processor, ProcessorTripwire } from "../../../types/processors.js";
import type { RunEventSink } from "../../../types/run-events.js";
import { emitRunEvent } from "../../emit-run-event.js";
import type { FixtureScript } from "../fixtures/types.js";
import { runOutputProcessors } from "./run-processors.js";

/**
 * Take the script's events out of view until {@link releaseProcessedScript} runs. Returns them.
 * @internal
 */
export function holdScriptEvents(script: FixtureScript): SDKMessage[] {
  const held = script.events;
  script.events = [];
  return held;
}

/** The processed form of each distinct text, so a processor's `warn()` fires once per text. */
class TextProcessing {
  readonly processed = new Map<string, string>();
  blocked: ProcessorTripwire | undefined;

  constructor(
    private readonly processors: readonly Processor[],
    private readonly agentId: string,
  ) {}

  /**
   * The text to show, or `undefined` for a text the processors blocked, and for any text not yet
   * processed once one was blocked.
   */
  async shown(text: string): Promise<string | undefined> {
    const known = this.processed.get(text);
    if (known !== undefined) return known;
    if (this.blocked !== undefined) return undefined;
    const outcome = await runOutputProcessors(this.processors, text, this.agentId);
    if (outcome.kind === "tripwire") {
      this.blocked = outcome.tripwire;
      return undefined;
    }
    this.processed.set(text, outcome.value);
    return outcome.value;
  }
}

/**
 * Process the held events, the reply and the conversation of a fixture script, then show the events.
 * @internal
 */
export async function releaseProcessedScript(args: {
  script: FixtureScript;
  held: readonly SDKMessage[];
  processors: readonly Processor[];
  agentId: string;
  onRunEvent: RunEventSink | undefined;
}): Promise<void> {
  const { script } = args;
  const texts = new TextProcessing(args.processors, args.agentId);
  for (const event of args.held) {
    const shown = await processEvent(event, texts);
    if (shown === undefined) break;
    script.events.push(shown);
  }
  const reply = script.result === undefined ? undefined : await texts.shown(script.result);
  if (reply !== undefined) script.result = reply;
  script.conversation = await processConversation(script.conversation, texts);
  if (texts.blocked === undefined) return;
  script.finalStatus = "cancelled";
  script.tripwire = texts.blocked;
  delete script.result;
  emitRunEvent(args.onRunEvent, { type: "tripwire", ...texts.blocked });
}

async function processEvent(
  event: SDKMessage,
  texts: TextProcessing,
): Promise<SDKMessage | undefined> {
  if (event.type !== "assistant") return event;
  const content = [];
  for (const block of event.message.content) {
    if (block.type !== "text") {
      content.push(block);
      continue;
    }
    const text = await texts.shown(block.text);
    if (text === undefined) return undefined;
    content.push({ ...block, text });
  }
  return { ...event, message: { ...event.message, content } };
}

/** Assistant texts get their processed form; one a processor did not let through leaves. */
async function processConversation(
  turns: readonly ConversationTurn[],
  texts: TextProcessing,
): Promise<ConversationTurn[]> {
  const out: ConversationTurn[] = [];
  for (const turn of turns) {
    out.push(
      turn.type === "agentConversationTurn"
        ? { ...turn, turn: { ...turn.turn, steps: await processSteps(turn.turn.steps, texts) } }
        : turn,
    );
  }
  return out;
}

async function processSteps(
  steps: readonly ConversationStep[],
  texts: TextProcessing,
): Promise<ConversationStep[]> {
  const out: ConversationStep[] = [];
  for (const step of steps) {
    if (step.type !== "assistantMessage") {
      out.push(step);
      continue;
    }
    const text = await texts.shown(step.message.text);
    if (text !== undefined) out.push({ ...step, message: { ...step.message, text } });
  }
  return out;
}
