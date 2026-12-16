import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Langfuse adapter (ADR D42). Its `register` carries four decision points that
 * never execute under the normal suite because the optional peer-dep is absent:
 * the no-op-provider skip, the already-attached dedup (EC-12) and the happy
 * path. Redirecting `safeRequire` runs them.
 */
const modules = new Map<string, unknown>();
const diag = vi.fn();

vi.mock("../../src/internal/telemetry/safe-require.js", () => ({
  safeRequire: (name: string) => modules.get(name),
}));
vi.mock("../../src/internal/diagnostics.js", () => ({
  diag: (msg: string) => diag(msg),
}));

class LangfuseSpanProcessor {}

function makeOtel(provider: Record<string, unknown>) {
  return { trace: { getTracerProvider: () => provider } };
}

async function loadAdapter() {
  vi.resetModules();
  const mod = await import("../../src/internal/telemetry/adapters/langfuse.js");
  return mod.langfuseAdapter;
}

beforeEach(() => {
  modules.clear();
  diag.mockClear();
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", "pk-lf-test");
  vi.stubEnv("LANGFUSE_SECRET_KEY", "sk-lf-test");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("langfuse adapter — identity", () => {
  it("declares the module it detects", async () => {
    const adapter = await loadAdapter();
    expect(adapter.moduleName).toBe("@langfuse/otel");
    expect(adapter.displayName).toBe("Langfuse");
  });

  it("reports undetected when @langfuse/otel is absent", async () => {
    const adapter = await loadAdapter();
    expect(adapter.detect()).toBe(false);
  });

  it("reports detected when @langfuse/otel resolves", async () => {
    modules.set("@langfuse/otel", { LangfuseSpanProcessor });
    const adapter = await loadAdapter();
    expect(adapter.detect()).toBe(true);
  });
});

describe("langfuse adapter — registration", () => {
  it("degrades silently when the optional dependency is absent", async () => {
    const adapter = await loadAdapter();
    expect(() => adapter.register()).not.toThrow();
  });

  it("does nothing when OTel itself is not installed", async () => {
    modules.set("@langfuse/otel", { LangfuseSpanProcessor });

    const adapter = await loadAdapter();
    expect(() => adapter.register()).not.toThrow();
  });

  it("skips a no-op tracer provider the user never configured", async () => {
    modules.set("@langfuse/otel", { LangfuseSpanProcessor });
    modules.set("@opentelemetry/api", makeOtel({}));

    const adapter = await loadAdapter();
    expect(() => adapter.register()).not.toThrow();
  });

  it("attaches the Langfuse span processor to a real provider", async () => {
    const addSpanProcessor = vi.fn();
    modules.set("@langfuse/otel", { LangfuseSpanProcessor });
    modules.set("@opentelemetry/api", makeOtel({ addSpanProcessor }));

    const adapter = await loadAdapter();
    adapter.register();

    expect(addSpanProcessor).toHaveBeenCalledTimes(1);
    expect(addSpanProcessor.mock.calls[0]?.[0]).toBeInstanceOf(LangfuseSpanProcessor);
  });

  it.each([
    ["no key at all", "", ""],
    ["only the public key", "pk-lf-test", ""],
    ["only the secret key", "", "sk-lf-test"],
    ["blank keys", "  ", "  "],
  ])("attaches nothing and reports not-wired with %s, so no span leaves for Langfuse", async (_, pk, sk) => {
    // The processor exports to Langfuse Cloud by default. Without credentials every export is a 401,
    // and the run's spans have already left the machine (getloopscale/loopzero-sdk#156).
    vi.stubEnv("LANGFUSE_PUBLIC_KEY", pk);
    vi.stubEnv("LANGFUSE_SECRET_KEY", sk);
    const addSpanProcessor = vi.fn();
    modules.set("@langfuse/otel", { LangfuseSpanProcessor });
    modules.set("@opentelemetry/api", makeOtel({ addSpanProcessor }));

    const adapter = await loadAdapter();

    expect(adapter.register()).toBe("not-wired");
    expect(addSpanProcessor).not.toHaveBeenCalled();
  });

  it("registers only once across repeated calls", async () => {
    const addSpanProcessor = vi.fn();
    modules.set("@langfuse/otel", { LangfuseSpanProcessor });
    modules.set("@opentelemetry/api", makeOtel({ addSpanProcessor }));

    const adapter = await loadAdapter();
    adapter.register();
    adapter.register();

    expect(addSpanProcessor).toHaveBeenCalledTimes(1);
  });

  it("does not attach a second processor when Langfuse is already wired (EC-12)", async () => {
    const addSpanProcessor = vi.fn();
    modules.set("@langfuse/otel", { LangfuseSpanProcessor });
    modules.set(
      "@opentelemetry/api",
      makeOtel({
        addSpanProcessor,
        getActiveSpanProcessor: () => new LangfuseSpanProcessor(),
      }),
    );

    const adapter = await loadAdapter();
    adapter.register();

    // The user wired Langfuse themselves; a second processor would double-export
    // every span to their Langfuse project.
    expect(addSpanProcessor).not.toHaveBeenCalled();
  });

  it("still attaches when the existing processor belongs to someone else", async () => {
    // § 4.2 — the accepting direction of the dedup predicate. A check that
    // matched ANY existing processor would silently disable Langfuse for every
    // user who already exports spans elsewhere.
    class OtlpSpanProcessor {}
    const addSpanProcessor = vi.fn();
    modules.set("@langfuse/otel", { LangfuseSpanProcessor });
    modules.set(
      "@opentelemetry/api",
      makeOtel({ addSpanProcessor, getActiveSpanProcessor: () => new OtlpSpanProcessor() }),
    );

    const adapter = await loadAdapter();
    adapter.register();

    expect(addSpanProcessor).toHaveBeenCalledTimes(1);
  });
});
