/** Reads a model request as text: how large it is, where it may be cut, and what a cut left out. */
import { createHash } from "node:crypto";
import type { RequestMessage, RequestMessagePart } from "loopzero-sdk";
import { estimateTokens } from "loopzero-sdk/compaction";

/** Roughly what Anthropic charges for one full-size image. */
const IMAGE_TOKENS = 1_600;

/** One message as it was said, for the observer's prompt and for `recall`. */
export interface ObservedTurn {
  role: "system" | "user" | "assistant";
  text: string;
}

/** How far into the transcript the observer got. */
export interface ObservedUpTo {
  /** Number of parts observed, counted from the first message. */
  parts: number;
  /** Identifies the last of them, so a transcript that was compacted since is noticed. */
  lastPart: string;
}

type ToolResult = Extract<RequestMessagePart, { type: "tool_result" }>;

function resultText({ content }: ToolResult): string {
  if (typeof content === "string") return content;
  return content.map((block) => (block.type === "text" ? block.text : "[image]")).join("\n");
}

/** Absent for a part that the stored transcript does not give back, or that says nothing. */
function partText(part: RequestMessagePart): string | undefined {
  switch (part.type) {
    case "text":
      return part.text === "" ? undefined : part.text;
    case "tool_use":
      return `[called ${part.name} with ${JSON.stringify(part.input)}]`;
    case "tool_result":
      return `[${part.isError === true ? "tool error" : "tool result"}] ${resultText(part)}`;
    case "image":
      return "[image]";
    case "thinking":
      return undefined;
  }
}

/** The text of each part that counts. The stored transcript may group them in other messages. */
function partTexts(message: RequestMessage): string[] {
  return message.content.map(partText).filter((text) => text !== undefined);
}

function partKey(text: string): string {
  return createHash("sha256").update(text).digest("base64url");
}

export function tokensOf(messages: readonly RequestMessage[]): number {
  return messages
    .flatMap((message) => message.content)
    .reduce(
      (sum, part) =>
        sum + (part.type === "image" ? IMAGE_TOKENS : estimateTokens(partText(part) ?? "")),
      0,
    );
}

export function turnsOf(messages: readonly RequestMessage[]): ObservedTurn[] {
  return messages
    .map((message) => ({ role: message.role, text: partTexts(message).join("\n") }))
    .filter((turn) => turn.text !== "");
}

/** A request may not open with a tool result whose call was left out. */
function canOpen(message: RequestMessage | undefined): boolean {
  return message?.content.every((part) => part.type !== "tool_result") ?? false;
}

/**
 * Where the newest messages that fit `keepTokens` begin. The last message always stays, with the
 * tool calls it answers.
 */
export function tailStart(messages: readonly RequestMessage[], keepTokens: number): number {
  let start = messages.length - 1;
  let kept = tokensOf(messages.slice(start));
  while (start > 0) {
    kept += tokensOf(messages.slice(start - 1, start));
    if (kept > keepTokens) break;
    start -= 1;
  }
  while (start > 0 && !canOpen(messages[start])) start -= 1;
  return Math.max(start, 0);
}

export function observedUpTo(messages: readonly RequestMessage[], end: number): ObservedUpTo {
  const texts = messages.slice(0, end).flatMap(partTexts);
  return { parts: texts.length, lastPart: partKey(texts.at(-1) ?? "") };
}

/**
 * The first message after `mark`, or 0 when the transcript no longer holds the observed part, as
 * after a compaction. A part that moved is looked for from the start: reading a message twice loses
 * nothing, and skipping one would.
 */
export function firstUnobserved(messages: readonly RequestMessage[], mark: ObservedUpTo): number {
  const owners = messages.flatMap((message, index) => partTexts(message).map(() => index));
  const keys = messages.flatMap(partTexts).map(partKey);
  const expected = mark.parts - 1;
  const last = keys[expected] === mark.lastPart ? expected : keys.indexOf(mark.lastPart);
  if (last === -1) return 0;
  const owner = owners[last] as number;
  const start = owners[last + 1] === owner ? owner : owner + 1;
  return canOpen(messages[start]) ? start : 0;
}

/**
 * Anthropic ties a signed thinking block to the messages before it, so those have to stay as they
 * are while a run that holds one goes on. A stored transcript has none.
 */
export function holdsSignedThinking(messages: readonly RequestMessage[]): boolean {
  return messages.some((message) =>
    message.content.some((part) => part.type === "thinking" && part.signature !== undefined),
  );
}

/**
 * What is sent from `start` on. When the observed part took the request the run works on, the
 * request goes first again: the model needs its exact words, and a provider wants a user first.
 */
export function unobservedFrom(
  messages: readonly RequestMessage[],
  start: number,
): readonly RequestMessage[] {
  const kept = messages.slice(start);
  const isRequest = (message: RequestMessage) => message.role === "user" && canOpen(message);
  if (kept.some(isRequest)) return kept;
  const request = messages.slice(0, start).findLast(isRequest);
  return request === undefined ? kept : [request, ...kept];
}
