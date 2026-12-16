import { type OTelTraceApi, registeredTracerProvider } from "../registered-provider.js";
import { safeRequire, type TelemetryAdapter, type TelemetryWiring } from "../safe-require.js";
import {
  attachSpanProcessor,
  canHostSpanProcessors,
  type VendorSpanProcessor,
} from "../vendor-span-processors.js";

/**
 * Arize Phoenix OTel adapter (T10.2, ADR D449). Detects `@arizeai/phoenix-otel` and attaches the
 * span processor its `getDefaultSpanProcessor` builds from `PHOENIX_COLLECTOR_ENDPOINT` and
 * `PHOENIX_API_KEY` to the registered OTel provider.
 *
 * @internal
 */

interface ArizeModule {
  getDefaultSpanProcessor: (params: Record<string, never>) => VendorSpanProcessor;
}

const MODULE_NAME = "@arizeai/phoenix-otel";

let registeredHere = false;

export const arizeAdapter: TelemetryAdapter = {
  moduleName: MODULE_NAME,
  displayName: "Arize Phoenix",
  detect: () => safeRequire<ArizeModule>(MODULE_NAME) !== undefined,
  register: (): TelemetryWiring => {
    if (registeredHere) return "instrumented";
    const arize = safeRequire<ArizeModule>(MODULE_NAME);
    const otel = safeRequire<{ trace: OTelTraceApi }>("@opentelemetry/api");
    if (arize === undefined || otel === undefined) return "not-wired";
    const provider = registeredTracerProvider(otel.trace);
    if (!canHostSpanProcessors(provider)) return "not-wired";
    attachSpanProcessor(provider, arize.getDefaultSpanProcessor({}));
    registeredHere = true;
    return "instrumented";
  },
};
