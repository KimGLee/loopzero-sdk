/** The agent, LLM and tool spans carry the OpenTelemetry GenAI semantic convention attributes. */

import { diag, metrics, trace } from "@opentelemetry/api";
import { AggregationTemporality, InMemoryMetricExporter } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { afterEach, describe, expect, it } from "vitest";
import { Agent } from "../../src/agent.js";
import { runAgentLoop } from "../../src/internal/agent-loop/loop.js";
import type { AgentLoopInputs } from "../../src/internal/agent-loop/types.js";
import type { LlmClient, LlmEvent, LlmFinish } from "../../src/internal/llm/types.js";
import { HooksExecutor } from "../../src/internal/runtime/hooks/hooks-executor.js";
import {
  _resetTelemetryCacheForTests,
  createTelemetry,
} from "../../src/internal/telemetry/tracer.js";
import { type RegisteredTelemetry, registerTelemetry } from "../../src/telemetry-node.js";
import { startFakeModelServer } from "../../src/testing/index.js";
import { useTempCwd } from "../helpers/temp-workspace.js";
import {
  findSpanEventually,
  findSpanOrThrow,
  installOtelTestCollector,
  uninstallOtelTestCollector,
} from "./helpers/otel-test-collector.js";

useTempCwd();

describe("GenAI span attributes through registerTelemetry", () => {
  let active: RegisteredTelemetry | undefined;
  afterEach(async () => {
    await active?.shutdown();
    active = undefined;
    trace.disable();
    metrics.disable();
    diag.disable();
    _resetTelemetryCacheForTests();
  });

  it("llm call span carries gen_ai usage attributes", async () => {
    const spanExporter = new InMemorySpanExporter();
    active = await registerTelemetry({
      endpoint: "http://localhost:4318/",
      serviceName: "gen-ai-test",
      spanExporter,
      metricExporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
    });
    _resetTelemetryCacheForTests();
    const server = await startFakeModelServer({ reply: "pong" });
    try {
      const agent = await Agent.create({
        apiKey: "local",
        model: server.model,
        local: { cwd: process.cwd() },
        telemetry: { enabled: true, autoDetect: false },
      });
      await (await agent.send("hi")).wait();
      await agent.dispose();
      await active.flush();
    } finally {
      await server.close();
    }

    const spans = spanExporter.getFinishedSpans();
    const llm = spans.find((s) => s.name === "llm.call");
    expect(llm?.attributes).toMatchObject({
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "fake-model",
      "gen_ai.provider.name": "lmstudio",
      "gen_ai.usage.input_tokens": 1,
      "gen_ai.usage.output_tokens": 1,
    });
    expect(llm?.attributes.inputTokens).toBe(1);
    const send = spans.find((s) => s.name === "agent.send");
    expect(send?.attributes).toMatchObject({
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.request.model": "fake-model",
      "gen_ai.usage.input_tokens": 1,
      "gen_ai.usage.output_tokens": 1,
    });
  });

  it("one send makes one agent.send span, with the run and the agent on it", async () => {
    const spanExporter = new InMemorySpanExporter();
    active = await registerTelemetry({
      endpoint: "http://localhost:4318/",
      serviceName: "gen-ai-test",
      spanExporter,
      metricExporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
    });
    _resetTelemetryCacheForTests();
    const server = await startFakeModelServer({ reply: "pong" });
    try {
      const agent = await Agent.create({
        apiKey: "local",
        model: server.model,
        local: { cwd: process.cwd() },
        telemetry: { enabled: true, autoDetect: false },
      });
      await (await agent.send("hi")).wait();
      await agent.dispose();
      await active.flush();
    } finally {
      await server.close();
    }

    const sends = spanExporter.getFinishedSpans().filter((s) => s.name === "agent.send");
    expect(sends).toHaveLength(1);
    expect(sends[0]?.attributes).toMatchObject({
      agentId: expect.any(String),
      runId: expect.any(String),
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.usage.input_tokens": 1,
    });
  });
});

/** One tool call on the first turn, then a text answer. */
function toolThenEndLlm(): LlmClient {
  let turn = 0;
  return {
    name: "anthropic",
    async *stream(): AsyncGenerator<LlmEvent, LlmFinish, void> {
      yield { type: "text_delta", text: "" };
      turn += 1;
      const toolCalls =
        turn === 1 ? [{ type: "tool_use" as const, id: "c1", name: "probe", input: {} }] : [];
      return {
        stopReason: turn === 1 ? "tool_use" : "end_turn",
        text: turn === 1 ? "" : "done",
        toolCalls,
        inputTokens: 3,
        outputTokens: 2,
      };
    },
  };
}

describe("GenAI span attributes on tool calls", () => {
  afterEach(async () => await uninstallOtelTestCollector());

  it("tool call span names the operation, the tool and the call id", async () => {
    installOtelTestCollector();
    await runAgentLoop({
      agentId: "gen-ai-tool",
      runId: "run-1",
      userMessage: "go",
      model: { id: "claude-sonnet-4-6" },
      llm: toolThenEndLlm(),
      mcp: new Map(),
      hooks: new HooksExecutor(process.cwd()),
      shellCwd: process.cwd(),
      shellSandbox: false,
      maxIterations: 4,
      telemetry: createTelemetry({ enabled: true }),
      customTools: [
        {
          name: "probe",
          description: "probe",
          inputSchema: { type: "object" },
          handler: () => "ok",
        },
      ],
    } satisfies AgentLoopInputs);

    await findSpanEventually("agent.send");
    expect(findSpanOrThrow("tool.call").attributes).toMatchObject({
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "probe",
      "gen_ai.tool.call.id": "c1",
    });
    expect(findSpanOrThrow("llm.call").attributes).toMatchObject({
      "gen_ai.provider.name": "anthropic",
      "gen_ai.request.model": "claude-sonnet-4-6",
    });
  });
});
