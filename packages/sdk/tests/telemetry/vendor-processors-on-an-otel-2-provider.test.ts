import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/*
 * The vendor packages as they are published (@langfuse/otel, @arizeai/phoenix-otel, posthog-node),
 * on the OpenTelemetry 2.x provider this package declares as its peer. A 2.x provider takes its span
 * processors only in its constructor, so it has no addSpanProcessor. Only the vendor modules are
 * replaced; OpenTelemetry and the agent are real.
 */

const vendorModules = new Map<string, unknown>();

vi.mock("../../src/internal/telemetry/safe-require.js", async (importActual) => {
  const actual =
    await importActual<typeof import("../../src/internal/telemetry/safe-require.js")>();
  return {
    ...actual,
    safeRequire: (name: string) =>
      vendorModules.has(name) ? vendorModules.get(name) : actual.safeRequire(name),
  };
});

class RecordingProcessor {
  readonly ended: string[] = [];
  flushes = 0;
  onStart(): void {}
  onEnd(span: { name: string }): void {
    this.ended.push(span.name);
  }
  async forceFlush(): Promise<void> {
    this.flushes += 1;
  }
  async shutdown(): Promise<void> {}
}

let cwd: string;
let provider: BasicTracerProvider;

beforeEach(async () => {
  vi.resetModules();
  vendorModules.clear();
  cwd = await mkdtemp(join(tmpdir(), "loopzero-vendor-otel2-"));
  provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(new InMemorySpanExporter())],
  });
  trace.setGlobalTracerProvider(provider);
});

afterEach(async () => {
  trace.disable();
  vi.unstubAllEnvs();
  await provider.shutdown();
  await rm(cwd, { recursive: true, force: true });
});

async function runOneSend(): Promise<void> {
  const { Agent } = await import("../../src/index.js");
  const { startScriptedModelServer } = await import("../../src/testing/index.js");
  const server = await startScriptedModelServer({ steps: [{ text: "ok" }] });
  try {
    const agent = await Agent.create({
      apiKey: "local",
      model: server.model,
      local: { cwd },
      telemetry: { enabled: true, autoDetect: true },
    });
    await (await agent.send("hello")).wait();
    await agent.dispose();
  } finally {
    await server.close();
  }
}

it("sends the agent's spans to the Langfuse processor and flushes it with the provider", async () => {
  vi.stubEnv("LANGFUSE_PUBLIC_KEY", "pk-lf-local");
  vi.stubEnv("LANGFUSE_SECRET_KEY", "sk-lf-local");
  const langfuse = new RecordingProcessor();
  vendorModules.set("@langfuse/otel", {
    LangfuseSpanProcessor: class {
      constructor() {
        // biome-ignore lint/correctness/noConstructorReturn: hands the test its recording instance.
        return langfuse;
      }
    },
  });

  await runOneSend();
  await provider.forceFlush();

  expect(langfuse.ended).toContain("llm.call");
  expect(langfuse.flushes).toBe(1);
});

it("sends the agent's spans to the Arize Phoenix default processor", async () => {
  const phoenix = new RecordingProcessor();
  vendorModules.set("@arizeai/phoenix-otel", { getDefaultSpanProcessor: () => phoenix });

  await runOneSend();

  expect(phoenix.ended).toContain("llm.call");
});

it("captures the agent's spans as PostHog events", async () => {
  vi.stubEnv("POSTHOG_API_KEY", "phc_local");
  const events: string[] = [];
  vendorModules.set("posthog-node", {
    PostHog: class {
      capture(event: { event: string }): void {
        events.push(event.event);
      }
    },
  });

  await runOneSend();

  expect(events).toContain("loopzero.llm.call");
});
