import type { SpanProcessorHost } from "./registered-provider.js";

/**
 * The OpenTelemetry `SpanProcessor` contract, as the vendor adapters build one.
 *
 * @internal
 */
export interface VendorSpanProcessor {
  onStart(span: unknown, parentContext: unknown): void;
  onEnd(span: unknown): void;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

/** The span calls the SDK makes on a span it forwards. */
interface ForwardableSpan {
  isRecording(): boolean;
}

/**
 * Processors attached to a provider that takes processors only in its constructor (the
 * OpenTelemetry 2.x `BasicTracerProvider` and its subclasses). The SDK hands them the spans it
 * starts itself, and the provider's `forceFlush` and `shutdown` reach them too.
 */
const forwarded: VendorSpanProcessor[] = [];
const forwardedSpans = new WeakSet<object>();
const hookedProviders = new WeakSet<object>();

/**
 * Whether `provider` records spans a processor can read: it either accepts processors after
 * construction (OpenTelemetry 1.x) or is an SDK provider with a flush lifecycle (2.x). The no-op
 * provider the API answers when the app registered none has neither.
 *
 * @internal
 */
export function canHostSpanProcessors(provider: SpanProcessorHost): boolean {
  if (provider.addSpanProcessor !== undefined) return true;
  return typeof provider.forceFlush === "function" && typeof provider.shutdown === "function";
}

/**
 * Attach `processor` to `provider`: through `addSpanProcessor` where the provider has it, else by
 * forwarding the SDK's own spans to it. Call {@link canHostSpanProcessors} first.
 *
 * @internal
 */
export function attachSpanProcessor(
  provider: SpanProcessorHost,
  processor: VendorSpanProcessor,
): void {
  if (provider.addSpanProcessor !== undefined) {
    provider.addSpanProcessor(processor);
    return;
  }
  forwarded.push(processor);
  hookLifecycle(provider);
}

function hookLifecycle(provider: SpanProcessorHost): void {
  if (hookedProviders.has(provider)) return;
  hookedProviders.add(provider);
  const flush = provider.forceFlush?.bind(provider);
  const shutdown = provider.shutdown?.bind(provider);
  provider.forceFlush = async () => {
    await flush?.();
    await Promise.all(forwarded.map((processor) => processor.forceFlush()));
  };
  provider.shutdown = async () => {
    await shutdown?.();
    await Promise.all(forwarded.map((processor) => processor.shutdown()));
  };
}

/** Hand a span the SDK just started to the forwarded processors, when it records. @internal */
export function forwardSpanStart(span: ForwardableSpan, parentContext: unknown): void {
  if (forwarded.length === 0 || !span.isRecording()) return;
  forwardedSpans.add(span);
  for (const processor of forwarded) processor.onStart(span, parentContext);
}

/** Hand a span the SDK just ended to the processors that saw it start. @internal */
export function forwardSpanEnd(span: object): void {
  if (!forwardedSpans.delete(span)) return;
  for (const processor of forwarded) processor.onEnd(span);
}
