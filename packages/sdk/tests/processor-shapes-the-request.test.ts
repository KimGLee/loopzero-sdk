/** `Processor.processRequest` sees and changes what each model call sends. */
import { describe, expect, it } from "vitest";
import { Agent, type Processor, type RequestProcessorContext } from "../src/index.js";
import { startAnthropicStub } from "./helpers/anthropic-recording-stub.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd();

const started = startAnthropicStub();

function agentWith(processRequest: Processor["processRequest"], model = "claude-sonnet-4-6") {
  return Agent.create({
    apiKey: "sk-ant-stub",
    model: { id: model },
    systemPrompt: "You are terse.",
    inputProcessors: [{ id: "shaper", processRequest }],
  });
}

describe("Processor.processRequest", () => {
  it("replaces the messages of one request and leaves the transcript whole", async () => {
    const seen: number[] = [];
    const agent = await agentWith(({ messages }) => {
      seen.push(messages.length);
      return { messages: messages.slice(-1) };
    });

    await (await agent.send("first")).wait();
    await (await agent.send("second")).wait();

    expect(seen).toEqual([1, 3]);
    expect(started.bodies[1]?.messages).toHaveLength(1);
  });

  it("adds a system block that has its own cache mark", async () => {
    const agent = await agentWith(() => ({ system: "Remember the sky." }));

    await (await agent.send("hello")).wait();

    expect(started.bodies[0]?.system).toEqual([
      expect.objectContaining({ text: "You are terse." }),
      { type: "text", text: "Remember the sky.", cache_control: { type: "ephemeral" } },
    ]);
  });

  it("calls a model for the processor and counts its tokens in the run", async () => {
    const answers: string[] = [];
    const agent = await agentWith(async ({ complete }: RequestProcessorContext) => {
      answers.push(await complete({ system: "Summarize.", prompt: "text" }));
      return undefined;
    });

    const result = await (await agent.send("hello")).wait();

    expect(answers).toEqual(["ok"]);
    expect(started.bodies[0]?.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "text" }] },
    ]);
    expect(result.usage?.inputTokens).toBe(10);
  });

  it("fails the run when it throws", async () => {
    const agent = await agentWith(() => {
      throw new Error("shaper broke");
    });

    const result = await (await agent.send("hello")).wait();

    expect(result.status).toBe("error");
    expect(result.error?.message).toContain("shaper broke");
    expect(started.bodies).toHaveLength(0);
  });
});
