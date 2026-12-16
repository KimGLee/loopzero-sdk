import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { metrics } from "@opentelemetry/api";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { afterAll, expect, it, onTestFinished } from "vitest";

import { applyAggregateCap } from "../../src/internal/runtime/context/context-aggregator.js";
import { loadPlainMarkdown } from "../../src/internal/runtime/context/context-loaders.js";
import { removeTempDirRobustSync } from "../helpers/temp-workspace.js";

class Reader extends MetricReader {
  protected override async onForceFlush(): Promise<void> {}
  protected override async onShutdown(): Promise<void> {}
}
const reader = new Reader();
metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
afterAll(() => metrics.disable());

async function total(name: string): Promise<number> {
  const { resourceMetrics } = await reader.collect();
  const metric = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .find((m) => m.descriptor.name === name);
  return (metric?.dataPoints ?? []).reduce((sum, point) => sum + Number(point.value), 0);
}

it("a truncated context file is counted on the OpenTelemetry meter", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ctx-count-"));
  onTestFinished(() => removeTempDirRobustSync(dir));
  const file = join(dir, "huge.md");
  await writeFile(file, "x".repeat(10_000));

  await loadPlainMarkdown(file, { maxBytesPerFile: 100 });

  expect(await total("context_files_truncated")).toBe(1);
});

it("context files dropped over the total budget are counted", async () => {
  const source = (id: string, priority: number) => ({
    id,
    source: `/${id}`,
    content: id.repeat(100),
    priority,
    truncated: false,
  });

  applyAggregateCap([source("a", 10), source("b", 20)], 50);

  expect(await total("context_files_total_truncated")).toBeGreaterThan(0);
});
