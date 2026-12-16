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
 * Without both keys it attaches nothing and reports `not-wired`. The processor exports to Langfuse
 * Cloud when `LANGFUSE_BASE_URL` is unset, so an app that merely has `@langfuse/otel` installed
 * would send its spans there and get a 401 for each export (getloopscale/loopzero-sdk#156).
 *
 * @internal
 */

interface LangfuseModule {
  LangfuseSpanProcessor: new () => VendorSpanProcessor;
}

const MODULE_NAME = "@langfuse/otel";

let registeredHere = false;

/** A blank value, the usual way to leave a variable unset in a `.env` or CI config, counts as absent. */
function present(value: string | undefined): boolean {
  return value !== undefined && value.trim().length > 0;
}

/** Both keys the processor authenticates with. */
function hasLangfuseKeys(): boolean {
  return present(process.env.LANGFUSE_PUBLIC_KEY) && present(process.env.LANGFUSE_SECRET_KEY);
}

/** EC-12: the user already attached a Langfuse processor to this provider. */
function hasLangfuseProcessor(provider: { getActiveSpanProcessor?: () => unknown }): boolean {
  const existing = provider.getActiveSpanProcessor?.();
  if (typeof existing !== "object" || existing === null) return false;
  return (existing.constructor?.name ?? "").toLowerCase().includes("langfuse");
}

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
    if (hasLangfuseProcessor(provider)) {
      registeredHere = true;
      return "instrumented";
    }
    if (!hasLangfuseKeys()) return "not-wired";
    attachSpanProcessor(provider, new lf.LangfuseSpanProcessor());
    registeredHere = true;
    return "instrumented";
  },
};
