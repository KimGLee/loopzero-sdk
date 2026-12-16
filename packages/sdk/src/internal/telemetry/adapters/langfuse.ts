import { type OTelTraceApi, registeredTracerProvider } from "../registered-provider.js";
import { safeRequire, type TelemetryAdapter, type TelemetryWiring } from "../safe-require.js";
import {
  attachSpanProcessor,
  canHostSpanProcessors,
  type VendorSpanProcessor,
} from "../vendor-span-processors.js";

/**
 * Langfuse OTel adapter (ADR D42). Detects `@langfuse/otel`, the package Langfuse publishes its
 * span processor in, and attaches a `LangfuseSpanProcessor` to the registered OTel provider. The
 * processor reads `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_BASE_URL` itself.
 *
 * EC-12: if a Langfuse processor is already attached, skips silently.
 *
 * @internal
 */

interface LangfuseModule {
  LangfuseSpanProcessor: new () => VendorSpanProcessor;
}

const MODULE_NAME = "@langfuse/otel";

let registeredHere = false;

export const langfuseAdapter: TelemetryAdapter = {
  moduleName: MODULE_NAME,
  displayName: "Langfuse",
  detect: () => safeRequire<LangfuseModule>(MODULE_NAME) !== undefined,
  register: (): TelemetryWiring => {
    if (registeredHere) return "instrumented";
    const lf = safeRequire<LangfuseModule>(MODULE_NAME);
    const otel = safeRequire<{ trace: OTelTraceApi }>("@opentelemetry/api");
    if (lf === undefined || otel === undefined) return "not-wired";
    const provider = registeredTracerProvider(otel.trace);
    // No provider is registered: the API's no-op provider records nothing a processor could read.
    if (!canHostSpanProcessors(provider)) return "not-wired";
    // EC-12: detect existing Langfuse processor on the provider.
    const existing = provider.getActiveSpanProcessor?.();
    if (typeof existing === "object" && existing !== null) {
      const ctor = existing.constructor?.name ?? "";
      if (ctor.toLowerCase().includes("langfuse")) {
        // Already wired — skip.
        registeredHere = true;
        return "instrumented";
      }
    }
    attachSpanProcessor(provider, new lf.LangfuseSpanProcessor());
    registeredHere = true;
    return "instrumented";
  },
};
