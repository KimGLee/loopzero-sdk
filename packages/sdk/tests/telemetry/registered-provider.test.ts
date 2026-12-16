import { afterEach, beforeEach, expect, it, vi } from "vitest";

/* `@opentelemetry/api` answers a proxy for the provider the app registered. The vendor adapters have
   to reach the registered one, where `addSpanProcessor` is. */

const modules = new Map<string, unknown>();

vi.mock("../../src/internal/telemetry/safe-require.js", () => ({
  safeRequire: (name: string) => modules.get(name),
}));

const added: unknown[] = [];

beforeEach(async () => {
  vi.resetModules();
  modules.clear();
  added.length = 0;
  const { ProxyTracerProvider } = await import("@opentelemetry/api");
  const proxy = new ProxyTracerProvider();
  proxy.setDelegate({
    getTracer: () => {
      throw new Error("no span is started here");
    },
    addSpanProcessor: (processor: unknown) => added.push(processor),
  } as never);
  modules.set("@opentelemetry/api", { trace: { getTracerProvider: () => proxy } });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("attaches Langfuse to the provider behind the proxy", async () => {
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", "pk-lf-local");
  vi.stubEnv("LANGFUSE_SECRET_KEY", "sk-lf-local");
  modules.set("@langfuse/otel", { LangfuseSpanProcessor: class {} });
  const { langfuseAdapter } = await import("../../src/internal/telemetry/adapters/langfuse.js");

  expect(langfuseAdapter.register()).toBe("instrumented");
  expect(added).toHaveLength(1);
});

it("attaches PostHog to the provider behind the proxy", async () => {
  vi.stubEnv("POSTHOG_API_KEY", "phc_test");
  modules.set("posthog-node", { PostHog: class {} });
  const { posthogAdapter } = await import("../../src/internal/telemetry/adapters/posthog.js");

  expect(posthogAdapter.register()).toBe("instrumented");
  expect(added).toHaveLength(1);
  vi.unstubAllEnvs();
});

it("attaches Arize Phoenix to the provider behind the proxy", async () => {
  modules.set("@arizeai/phoenix-otel", { getDefaultSpanProcessor: () => ({}) });
  const { arizeAdapter } = await import("../../src/internal/telemetry/adapters/arize.js");

  expect(arizeAdapter.register()).toBe("instrumented");
  expect(added).toHaveLength(1);
});
