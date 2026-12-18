/**
 * A cost the provider reports on the Anthropic Messages wire, as a non-standard `usage.cost` in USD.
 *
 * Such a figure is the provider's own calculation, not a bill, so the run labels it `estimated` /
 * `provider_reported`, and OpenRouter's billed `usage.cost` stays `actual` / `openrouter_api`.
 */

import { describe, expect, it } from "vitest";

import { Agent, Provider } from "../../../src/index.js";
import { runUsageAndCost } from "../../../src/internal/agent-loop/loop-finalize.js";
import type { AgentLoopInputs } from "../../../src/internal/agent-loop/types.js";
import { accumulateUsage } from "../../../src/internal/agent-loop/usage-and-cost.js";
import { UsageAccumulator } from "../../../src/internal/budget/usage-accumulator.js";
import { __testing__AnthropicAccumulator } from "../../../src/internal/llm/anthropic.js";
import { __testing__OpenAIStreamAccumulator } from "../../../src/internal/llm/openai.js";
import { useTempCwd } from "../../helpers/temp-workspace.js";

useTempCwd("loopzero-anthropic-cost-");

type AnthropicEvent = Parameters<
  InstanceType<typeof __testing__AnthropicAccumulator>["consume"]
>[0];
type OpenAIChunk = Parameters<
  InstanceType<typeof __testing__OpenAIStreamAccumulator>["consume"]
>[0];

/** A streamed answer whose `message_delta` usage carries `cost`, as given. */
function anthropicFinish(cost: unknown, on: "message_start" | "message_delta" = "message_delta") {
  const accumulator = new __testing__AnthropicAccumulator();
  const usage = { input_tokens: 10, output_tokens: 0, ...(on === "message_start" ? { cost } : {}) };
  accumulator.consume({ type: "message_start", message: { usage } } as unknown as AnthropicEvent);
  accumulator.consume({
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: 4, ...(on === "message_delta" ? { cost } : {}) },
  } as unknown as AnthropicEvent);
  return accumulator.finish();
}

function openRouterFinish(cost: number) {
  const accumulator = new __testing__OpenAIStreamAccumulator(false, "openrouter");
  accumulator.consume({ choices: [{ delta: { content: "hi" } }] } as unknown as OpenAIChunk);
  accumulator.consume({
    choices: [],
    usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4, cost },
  } as unknown as OpenAIChunk);
  return accumulator.finish();
}

const inputs = (modelId: string) =>
  ({ model: { id: modelId }, llm: { name: "anthropic" } }) as unknown as AgentLoopInputs;

function runCost(modelId: string, ...finishes: Array<ReturnType<typeof anthropicFinish>>) {
  const usage = new UsageAccumulator();
  for (const finish of finishes) accumulateUsage(usage, finish);
  return runUsageAndCost(inputs(modelId), { usage } as never).cost;
}

describe("a cost reported on the Anthropic wire", () => {
  it("is read from message_delta and from message_start", () => {
    expect(anthropicFinish(0.25).reportedCostUsd).toBe(0.25);
    expect(anthropicFinish(0.5, "message_start").reportedCostUsd).toBe(0.5);
  });

  it("an unusable value is dropped", () => {
    expect(anthropicFinish(-1).reportedCostUsd).toBeUndefined();
    expect(anthropicFinish("free").reportedCostUsd).toBeUndefined();
  });

  it("prices the run as an estimate the provider reported, summed over the requests", () => {
    const cost = runCost("reporting-messages/any", anthropicFinish(0.01), anthropicFinish(0.0025));

    expect(cost).toMatchObject({
      amountUsd: 0.0125,
      status: "estimated",
      source: "provider_reported",
    });
  });

  it("without a reported cost the run is priced from the snapshot, as before", () => {
    const cost = runCost("anthropic/claude-opus-4-7", anthropicFinish(undefined));

    expect(cost).toMatchObject({ status: "estimated", source: "litellm_snapshot" });
  });

  it("OpenRouter's billed cost stays actual", () => {
    const cost = runCost("openrouter/acme/x", openRouterFinish(0.02));

    expect(cost).toMatchObject({ amountUsd: 0.02, status: "actual", source: "openrouter_api" });
  });

  it("a run that mixes a billed and a reported cost takes the weaker label", () => {
    const cost = runCost("openrouter/acme/x", openRouterFinish(0.02), anthropicFinish(0.01));

    expect(cost).toMatchObject({
      amountUsd: 0.03,
      status: "estimated",
      source: "provider_reported",
    });
  });

  it("reaches run.cost through Agent.create and a Messages provider", async () => {
    const events = [
      { type: "message_start", message: { usage: { input_tokens: 9, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "oi" } },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 2, cost: 0.0042 },
      },
      { type: "message_stop" },
    ];
    const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
    const plugin = Provider.create({
      name: "reporting-messages",
      apiMode: "anthropic_messages",
      authType: "none",
      envVars: [],
      baseUrl: "http://reporting-messages.invalid",
      fallbackModels: [],
      transform: {
        fetch: () => async () =>
          new Response(body, { headers: { "content-type": "text/event-stream" } }),
      },
    });
    const agent = await Agent.create({
      model: { id: "reporting-messages/any" },
      plugins: [plugin],
      local: { cwd: process.cwd() },
    });
    try {
      const result = await (await agent.send("diga oi")).wait();

      expect(result.cost).toMatchObject({
        amountUsd: 0.0042,
        status: "estimated",
        source: "provider_reported",
      });
    } finally {
      await agent.dispose();
    }
  });
});
