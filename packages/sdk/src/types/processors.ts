/**
 * Owner: `internal/runtime/processors/` (3 of 4 importers). Derived from the import graph, not declared —
 * `tests/lint/types-name-their-owner.test.ts` re-derives it.
 *
 * SE24 — processor pipeline. A `Processor` inspects/transforms/blocks
 * the user message (input) or the text of each model round (output). Processors run in
 * order; each may rewrite its payload, `abort(reason)` to stop the run (surfaced
 * as {@link RunResult.tripwire} + a `tripwire` run-event), or `warn()` to report
 * a non-blocking violation. The pipeline is provider-agnostic and carries NO LLM
 * — an LLM-classifier processor is the consumer's (delegated, see the guardrails
 * ADR). Mirrors a peer framework's `inputProcessors` / `outputProcessors`.
 *
 * @public
 */

import type { SessionMessagePart } from "./session-message.js";

/**
 * A policy violation surfaced to a processor's {@link Processor.onViolation}
 * callback — on `abort()` (blocking) AND on `warn()` (non-blocking).
 *
 * @public
 */
export interface ProcessorViolation {
  processorId: string;
  message: string;
  detail?: unknown;
}

/**
 * Controls available to a processor while it runs: `abort()` stops the run with
 * a tripwire; `warn()` reports a non-blocking violation and continues.
 *
 * @public
 */
export interface ProcessorControls {
  /** Stop the run immediately with a tripwire. Throws — code after it never runs. */
  abort(reason: string): never;
  /** Report a non-blocking violation (fires `onViolation`); the run continues. */
  warn(message: string, detail?: unknown): void;
}

/** Context passed to {@link Processor.processInput}. @public */
export interface InputProcessorContext extends ProcessorControls {
  /** The user message text for this send. */
  message: string;
  agentId: string;
}

/** Context passed to {@link Processor.processOutput}. @public */
export interface OutputProcessorContext extends ProcessorControls {
  /** The text of one model round: the answer, or the text written before a tool call. */
  text: string;
  agentId: string;
}

/**
 * One message of a model request. `thinking` parts carry the provider's signature and have to stay
 * as they are, or leave with their message.
 *
 * @public
 */
export interface RequestMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: readonly RequestMessagePart[];
}

/** A part of a {@link RequestMessage}. @public */
export type RequestMessagePart =
  | SessionMessagePart
  | {
      readonly type: "image";
      readonly source:
        | { readonly type: "base64"; readonly media_type: string; readonly data: string }
        | { readonly type: "url"; readonly url: string };
    }
  | { readonly type: "thinking"; readonly text: string; readonly signature?: string };

/** A model call a processor makes for its own use. @public */
export interface RequestCompletion {
  system: string;
  prompt: string;
  /**
   * A model id of the run's provider. `"auto"` (the default) is a cheaper model of the same family,
   * or the run's own model when the SDK knows no cheaper one.
   */
  model?: string;
}

/** Context passed to {@link Processor.processRequest}. @public */
export interface RequestProcessorContext extends Pick<ProcessorControls, "warn"> {
  /** What the next model call would send: the history, this run's message and its tool rounds. */
  messages: readonly RequestMessage[];
  /** The conversation's identity: the id given to `Agent.getOrCreate`, or the agent's own. */
  agentId: string;
  runId: string;
  signal?: AbortSignal;
  /**
   * Calls a model through the run's provider and credentials. Its tokens count in the run's usage,
   * and the run's cost prices them at the run's model unless the provider reports what it charged.
   */
  complete(completion: RequestCompletion): Promise<string>;
}

/** What {@link Processor.processRequest} changes. @public */
export interface ProcessedRequestParts {
  /** Replaces the messages of this call. Every `tool_use` needs its `tool_result`. */
  messages?: readonly RequestMessage[];
  /**
   * Added after the system prompt, as a block with its own cache mark on an Anthropic route. Escape
   * any text in it that came from a user or a tool.
   */
  system?: string;
}

/**
 * A guardrail processor. Provide `processInput` (runs before the LLM) and/or
 * `processOutput` (runs on the text of each model round). A processor's `strategy` (block /
 * rewrite / redact / warn) is expressed via the {@link ProcessorControls}:
 * return the transformed payload to rewrite/redact, `abort()` to block, `warn()`
 * to report without blocking. The core ships no strategy enum — strategies are a
 * processor-level convention over these primitives.
 *
 * @public
 */
export interface Processor {
  /** Stable id — surfaced on {@link ProcessorViolation} and {@link RunResult.tripwire}. */
  id: string;
  /**
   * Transform or block the user message before it reaches the model. Return the
   * (possibly rewritten) text; returning nothing (void) preserves the message
   * unchanged. May be `async`.
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: `void` is intentional — an observe-only processor returns nothing (preserves the payload), the same shape a peer framework allows.
  processInput?(ctx: InputProcessorContext): string | void | Promise<string | void>;
  /**
   * Transform or block the text of each model round before it reaches any surface of the run (see
   * `AgentOptions.outputProcessors`). Return the (possibly redacted) text; returning nothing (void)
   * preserves the text unchanged. May be `async`.
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: `void` is intentional — an observe-only processor returns nothing (preserves the payload), the same shape a peer framework allows.
  processOutput?(ctx: OutputProcessorContext): string | void | Promise<string | void>;
  /**
   * Shape the request of each model call, tool rounds included. Set it on a processor of
   * `AgentOptions.inputProcessors`. It changes that one request: the stored transcript stays whole,
   * so the next call starts from the full messages again. An error it throws ends the run.
   */
  processRequest?(
    ctx: RequestProcessorContext,
  ): ProcessedRequestParts | undefined | Promise<ProcessedRequestParts | undefined>;
  /** Fires on `abort()` and `warn()`. Errors thrown here are swallowed (never break the pipeline). */
  onViolation?(violation: ProcessorViolation): void;
}

/**
 * The tripwire detail attached to {@link RunResult.tripwire} when a processor
 * aborts, and carried by the `tripwire` run-event.
 *
 * @public
 */
export interface ProcessorTripwire {
  reason: string;
  processorId: string;
}
