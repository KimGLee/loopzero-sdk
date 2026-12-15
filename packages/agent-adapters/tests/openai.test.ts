import {
  Agent,
  type Model,
  type ModelRequest,
  tool as openaiTool,
  Runner,
  Usage,
} from "@openai/agents";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createOpenAIAgentTool, type OpenAIAgentToolOptions } from "../src/openai.js";

type Output = Awaited<ReturnType<Model["getResponse"]>>["output"];

const say = (text: string): Output => [
  {
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text }],
  },
];
const useTool = (callId: string): Output => [
  {
    type: "function_call",
    callId,
    name: "send_email",
    arguments: '{"to":"ana"}',
    status: "completed",
  },
];

/** The real SDK over a model that answers from a list. */
function agentOver(...answers: Output[]) {
  const requests: ModelRequest[] = [];
  const model: Model = {
    async getResponse(request) {
      requests.push(request);
      return { usage: new Usage(), output: answers.shift() ?? say("nothing left") };
    },
    // biome-ignore lint/correctness/useYield: this model is never streamed
    async *getStreamedResponse() {
      throw new Error("not streamed");
    },
  };
  const sent = vi.fn(async ({ to }: { to: string }) => `sent to ${to}`);
  const agent = new Agent({
    name: "mailer",
    model,
    tools: [
      openaiTool({
        name: "send_email",
        description: "Sends an email.",
        parameters: z.object({ to: z.string() }),
        needsApproval: true,
        execute: sent,
      }),
    ],
  });
  return { agent, requests, sent };
}

const create = (config: Pick<OpenAIAgentToolOptions, "agent"> & Partial<OpenAIAgentToolOptions>) =>
  createOpenAIAgentTool({
    name: "mailer",
    description: "Sends email.",
    onPermissionRequest: () => true,
    runner: new Runner({ tracingDisabled: true }),
    ...config,
  });

describe("createOpenAIAgentTool", () => {
  it("openai agent tool continues the same session on the second call", async () => {
    const { agent, requests } = agentOver(say("first"), say("second"), say("other"));
    const tool = create({ agent });

    expect(await tool.handler({ prompt: "one" }, { threadId: "ana" })).toBe("first");
    expect(await tool.handler({ prompt: "two" }, { threadId: "ana" })).toBe("second");
    await tool.handler({ prompt: "three" }, { threadId: "bia" });

    const inputs = requests.map((request) => JSON.stringify(request.input));
    expect(inputs[1]).toContain("one");
    expect(inputs[1]).toContain("first");
    expect(inputs[2]).not.toContain("one");
  });

  it("runs a tool that needs approval once it is allowed", async () => {
    const { agent, sent } = agentOver(useTool("c1"), say("done"));
    const ask = vi.fn(() => true);

    const answer = await create({ agent, onPermissionRequest: ask }).handler(
      { prompt: "x" },
      { threadId: "ana" },
    );

    expect(answer).toBe("done");
    expect(sent).toHaveBeenCalledOnce();
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: "send_email", input: { to: "ana" }, threadId: "ana" }),
    );
  });

  it("tells the agent why a tool was refused, and does not run it", async () => {
    const { agent, sent, requests } = agentOver(useTool("c1"), say("understood"));
    const onPermissionRequest = () => ({ allow: false, message: "not on a Friday" });

    const answer = await create({ agent, onPermissionRequest }).handler({ prompt: "x" });

    expect(answer).toBe("understood");
    expect(sent).not.toHaveBeenCalled();
    expect(JSON.stringify(requests[1]?.input)).toContain("not on a Friday");
  });

  it("cannot be created without onPermissionRequest", () => {
    const { agent } = agentOver();
    expect(() => create({ agent, onPermissionRequest: undefined as never })).toThrow(
      expect.objectContaining({ code: "permission_handler_required" }),
    );
  });

  it("stops after maxTurns", async () => {
    const { agent } = agentOver(useTool("c1"), useTool("c2"), useTool("c3"));
    const call = Promise.resolve(create({ agent, maxTurns: 2 }).handler({ prompt: "x" }));

    await expect(call).rejects.toThrow(/Max turns/);
  });
});
