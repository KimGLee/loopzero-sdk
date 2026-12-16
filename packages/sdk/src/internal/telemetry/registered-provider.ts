/** The part of an OpenTelemetry tracer provider that the vendor adapters use. */
export interface SpanProcessorHost {
  addSpanProcessor?: (processor: unknown) => void;
  getActiveSpanProcessor?: () => unknown;
  forceFlush?: () => Promise<void>;
  shutdown?: () => Promise<void>;
}

/** The part of `trace` from `@opentelemetry/api` that the vendor adapters use. */
export interface OTelTraceApi {
  getTracerProvider(): SpanProcessorHost & { getDelegate?: () => SpanProcessorHost };
}

/**
 * The tracer provider the app registered. `getTracerProvider()` answers a proxy that only hands out
 * tracers, so a method of the registered provider has to be looked up on the proxy's delegate.
 *
 * @internal
 */
export function registeredTracerProvider(trace: OTelTraceApi): SpanProcessorHost {
  const provider = trace.getTracerProvider();
  return provider.getDelegate?.() ?? provider;
}
