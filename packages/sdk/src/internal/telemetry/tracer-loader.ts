/**
 * Shared OTel tracer loader (extracted to eliminate cross-module clones —
 * was previously inlined in cache/, workflow/, eval/, handoff/ telemetry
 * modules). Lazy-loads `@opentelemetry/api` via `createRequire`; users
 * without OTel installed pay zero cost.
 *
 * Internal module, not part of the public API.
 */

import { createRequire } from "node:module";

export interface SpanLike {
  setAttribute(key: string, value: string | number | boolean): SpanLike;
  end(): void;
}

export const noopSpan: SpanLike = {
  setAttribute: () => noopSpan,
  end: () => undefined,
};

export interface TracerLike {
  startSpan(
    name: string,
    options?: { attributes?: Record<string, string | number | boolean> },
  ): SpanLike;
}

interface CacheEntry {
  tracer: TracerLike | null;
}

const tracerCache = new Map<string, CacheEntry>();

export function getTracer(name: string, version = "1.0.0"): TracerLike | undefined {
  const cached = tracerCache.get(name);
  if (cached !== undefined) return cached.tracer ?? undefined;
  try {
    const r = createRequire(import.meta.url);
    const otel = r("@opentelemetry/api") as {
      trace?: { getTracer: (n: string, v?: string) => TracerLike };
    };
    if (otel.trace?.getTracer === undefined) {
      tracerCache.set(name, { tracer: null });
      return undefined;
    }
    const tracer = otel.trace.getTracer(name, version);
    tracerCache.set(name, { tracer });
    return tracer;
  } catch {
    tracerCache.set(name, { tracer: null });
    return undefined;
  }
}

export function resetTracerCacheForTests(): void {
  tracerCache.clear();
}

type CounterAttributes = Record<string, string | number | boolean | string[]>;
interface CounterLike {
  add(value: number, attributes?: CounterAttributes): void;
}
/**
 * Adds `value` to the OpenTelemetry counter `name` on the global meter provider. A no-op when
 * `@opentelemetry/api` is not installed, and never throws: telemetry must not break its caller.
 * The counter is looked up on each call, because a provider registered after the first call would
 * otherwise never see it, and the SDK returns the same instrument for the same name.
 *
 * Counters used to go to a `globalThis.__loopzero_tracer` hook that nothing installed, so they
 * were never recorded (getloopscale/loopzero-sdk#88).
 */
export function addCounter(name: string, value: number, attributes?: CounterAttributes): void {
  try {
    const r = createRequire(import.meta.url);
    const otel = r("@opentelemetry/api") as {
      metrics?: { getMeter(n: string): { createCounter(n: string): CounterLike } };
    };
    otel.metrics?.getMeter("loopzero-sdk").createCounter(name).add(value, attributes);
  } catch {
    // Telemetry must never break the caller.
  }
}
