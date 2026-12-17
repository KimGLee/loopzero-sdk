/**
 * `AgentOptions.outputProcessors` inside the agent loop (getloopscale/loopzero-sdk#160).
 *
 * The processors used to run on `run.wait()` only, so `run.stream()`, `run.events()`, the live
 * `onDelta` text and the stored history all carried the text the model wrote, and a redacted answer
 * reached the model again on the next turn. Running them here, on each round's text before it is
 * recorded anywhere, is what lets every one of those surfaces carry the processed text: they are all
 * fed from what the loop records.
 *
 * A processor sees the whole text of a round, so the round's text deltas are held while processors
 * are configured and leave once, processed, when the round ends. Without processors nothing is held.
 *
 * Internal module, not part of the public API.
 */

import { emitRunEvent } from "../emit-run-event.js";
import { runOutputProcessors } from "../runtime/processors/run-processors.js";
import { safeCall } from "../runtime/system-prompt/safe-call.js";
import type { LoopContext } from "./loop-context-init.js";
import { buildAssistantEvent } from "./message-builders.js";
import type { AgentLoopInputs } from "./types.js";

/** Whether the round's text deltas wait for the processors instead of streaming token by token. */
export function holdsTextDeltas(inputs: AgentLoopInputs): boolean {
  return (inputs.outputProcessors?.length ?? 0) > 0;
}

/**
 * Run the output processors over one text the run is about to show. Returns the text to show, or
 * `undefined` when a processor blocked it: the run is then marked `cancelled` with the tripwire, the
 * `tripwire` run event is sent, and the caller must record the text nowhere.
 *
 * `releaseDelta` sends the processed text as the round's one `text-delta`: set it for text the model
 * streamed, whose deltas were held.
 */
export async function processOutputText(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
  text: string,
  { releaseDelta }: { releaseDelta: boolean },
): Promise<string | undefined> {
  const processors = inputs.outputProcessors ?? [];
  if (processors.length === 0 || text.length === 0) return text;
  const outcome = await runOutputProcessors(processors, text, inputs.agentId);
  if (outcome.kind === "tripwire") {
    ctx.tripwire = outcome.tripwire;
    ctx.finalStatus = "cancelled";
    ctx.finalText = "";
    emitRunEvent(inputs.runEventSink, { type: "tripwire", ...outcome.tripwire });
    return undefined;
  }
  if (releaseDelta && outcome.value.length > 0) await emitTextDelta(inputs, outcome.value);
  return outcome.value;
}

/**
 * The partial text of a round that failed mid-stream, held because processors are configured: it is
 * shown only once they have seen it, and a blocked one is dropped. The run still ends in `error`, so
 * a block here sends the `tripwire` run event without putting a tripwire on the result. A caller's
 * own abort keeps its `[aborted]` marker, which is the SDK's text.
 */
export async function showErroredRoundText(
  inputs: AgentLoopInputs,
  ctx: LoopContext,
  text: string,
): Promise<void> {
  if (!holdsTextDeltas(inputs) || text.length === 0 || inputs.signal?.aborted === true) return;
  const shown = await processOutputText(inputs, ctx, text, { releaseDelta: true });
  if (shown === undefined) return;
  ctx.finalText = shown;
  if (shown.length > 0) ctx.events.push(buildAssistantEvent(inputs, shown));
}

/** Hand one `text-delta` to `SendOptions.onDelta`; a throwing callback never breaks the run. */
export async function emitTextDelta(inputs: AgentLoopInputs, text: string): Promise<void> {
  if (inputs.onDelta === undefined) return;
  const cb = inputs.onDelta;
  await safeCall(
    () => cb({ update: { type: "text-delta", text } }),
    undefined,
    "SendOptions.onDelta",
  );
}
