import { describe, expect, it } from "vitest";
import { Agent, UnknownAgentError } from "../../../src/index.js";
import { runAgentLoop } from "../../../src/internal/agent-loop/loop.js";
import { startScriptedModelServer } from "../../../src/testing/index.js";
import { useTempCwd } from "../../helpers/temp-workspace.js";
import { makeLoopInputs } from "./_helpers/make-inputs.js";

useTempCwd();

async function runTools(
  failures: boolean[],
  options: { throwOnError?: boolean; reply?: string } = {},
) {
  const steps = failures.map((_, n) => ({ toolCalls: [{ name: "probe", input: { n } }] }));
  const server = await startScriptedModelServer({
    steps: options.reply === undefined ? steps : [...steps, { text: options.reply }],
  });
  try {
    const agent = await Agent.create({
      apiKey: "local",
      model: server.model,
      throwOnError: options.throwOnError ?? false,
      tools: [
        {
          name: "probe",
          description: "Probe",
          inputSchema: { type: "object", properties: { n: { type: "integer" } } },
          handler(input) {
            if (failures[Number(input.n)]) throw new Error("Probe failed");
            return "ok";
          },
        },
      ],
    });
    try {
      return await (await agent.send("Probe")).wait();
    } finally {
      await agent.dispose();
      server.assertConsumed();
    }
  } finally {
    await server.close();
  }
}

describe("consecutive tool errors", () => {
  it("explains why the run stopped after three failed rounds", async () => {
    const result = await runTools([true, true, true]);

    expect(result.status).toBe("error");
    expect(result.error?.code).toBe("consecutive_tool_error_limit");
    expect(result.error?.message).toContain("3 consecutive");
    expect(result.error?.cause).toBeInstanceOf(UnknownAgentError);
  });

  it("rejects wait with the typed cause when throwOnError is enabled", async () => {
    const result = runTools([true, true, true], { throwOnError: true });

    await expect(result).rejects.toMatchObject({
      name: "UnknownAgentError",
      code: "consecutive_tool_error_limit",
    });
  });

  it("resets the streak after a successful tool round", async () => {
    const result = await runTools([true, true, false, true, true], { reply: "recovered" });

    expect(result.status).toBe("finished");
    expect(result.result).toBe("recovered");
    expect(result.error).toBeUndefined();
  });

  it("keeps cancellation free of error details when it coincides with the limit", async () => {
    const controller = new AbortController();
    const inputs = makeLoopInputs({
      signal: controller.signal,
      maxConsecutiveToolErrors: 1,
      llm: {
        name: "mock",
        async *stream() {
          yield { type: "text_delta", text: "" };
          return {
            stopReason: "tool_use",
            text: "",
            inputTokens: 1,
            outputTokens: 1,
            toolCalls: [{ type: "tool_use", id: "call-1", name: "missing", input: {} }],
          };
        },
      },
      onStep: ({ step }) => {
        if (step.type === "toolResult") controller.abort();
      },
    });

    const output = await runAgentLoop(inputs);

    expect(output.finalStatus).toBe("cancelled");
    expect(output.error).toBeUndefined();
  });
});
