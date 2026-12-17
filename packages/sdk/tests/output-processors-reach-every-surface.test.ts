import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent } from "../src/agent.js";
import { type GeneralPlugin, Plugin } from "../src/index.js";
import { startScriptedModelServer } from "../src/testing/index.js";
import type { AgentOptions } from "../src/types/agent.js";
import type { SDKMessage } from "../src/types/messages.js";
import type { Processor } from "../src/types/processors.js";
import type { RunTimelineEvent } from "../src/types/run.js";
import type { RunEvent } from "../src/types/run-events.js";
import type { InteractionUpdate } from "../src/types/updates.js";
import { createTempWorkspace, type TempWorkspace } from "./helpers/temp-workspace.js";

/*
 * When `outputProcessors` are configured, no surface of a run carries text the processors did not
 * see: `stream()`, `events()`, `SendOptions.onDelta`, the stored history the next turn sends to the
 * model, and the text the model wrote before a tool call. Driven through `Agent.create` against the
 * scripted model server, so the real agent loop runs.
 */

const ORIGINAL = "the code is SECRET-42";
const redactor: Processor = {
  id: "redactor",
  processOutput: (ctx) => ctx.text.replaceAll("SECRET-42", "[REDACTED]"),
};
const blocker: Processor = {
  id: "blocker",
  processOutput: (ctx) => (ctx.text.includes("SECRET-42") ? ctx.abort("leak") : ctx.text),
};

let workspace: TempWorkspace;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  workspace = await createTempWorkspace();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await workspace.cleanup();
});

async function setup(
  steps: Parameters<typeof startScriptedModelServer>[0]["steps"],
  options: Partial<AgentOptions>,
) {
  const server = await startScriptedModelServer({ steps });
  const agent = await Agent.create({
    apiKey: "local",
    model: server.model,
    local: { cwd: workspace.cwd },
    ...options,
  });
  cleanups.push(async () => {
    await agent.dispose();
    await server.close();
  });
  return { agent, server };
}

/** Everything one send exposes, collected from every surface at once. */
async function observeSend(agent: Awaited<ReturnType<typeof setup>>["agent"], prompt: string) {
  const deltas: InteractionUpdate[] = [];
  const runEvents: RunEvent[] = [];
  const run = await agent.send(prompt, {
    onDelta: ({ update }) => {
      deltas.push(update);
    },
    onRunEvent: (event) => {
      runEvents.push(event);
    },
  });
  const timeline: RunTimelineEvent[] = [];
  const messages: SDKMessage[] = [];
  await Promise.all([
    (async () => {
      for await (const event of run.events()) timeline.push(event);
    })(),
    (async () => {
      for await (const message of run.stream()) messages.push(message);
    })(),
  ]);
  const result = await run.wait();
  const textDeltas = deltas.flatMap((d) => (d.type === "text-delta" ? [d.text] : []));
  return { result, deltas, textDeltas, timeline, messages, runEvents };
}

function assistantTexts(messages: readonly SDKMessage[]): string[] {
  return messages.flatMap((m) =>
    m.type === "assistant"
      ? m.message.content.flatMap((b) => (b.type === "text" ? [b.text] : []))
      : [],
  );
}

describe("output processors on every surface of a run", () => {
  it("stream() carries the processed text of the answer", async () => {
    const { agent } = await setup([{ text: ORIGINAL }], { outputProcessors: [redactor] });

    const seen = await observeSend(agent, "hi");

    expect(assistantTexts(seen.messages)).toEqual(["the code is [REDACTED]"]);
    expect(JSON.stringify(seen.messages)).not.toContain("SECRET-42");
    expect(seen.result.result).toBe("the code is [REDACTED]");
  });

  it("events() carries the processed text in its deltas and its messages", async () => {
    const { agent } = await setup([{ text: ORIGINAL }], { outputProcessors: [redactor] });

    const seen = await observeSend(agent, "hi");

    expect(JSON.stringify(seen.timeline)).not.toContain("SECRET-42");
    const timelineDeltas = seen.timeline.flatMap((e) =>
      e.kind === "delta" && e.update.type === "text-delta" ? [e.update.text] : [],
    );
    expect(timelineDeltas.join("")).toBe("the code is [REDACTED]");
  });

  it("onDelta receives the round's text once, already processed", async () => {
    const { agent } = await setup([{ text: ORIGINAL }], { outputProcessors: [redactor] });

    const seen = await observeSend(agent, "hi");

    expect(seen.textDeltas).toEqual(["the code is [REDACTED]"]);
  });

  it("the next turn sends the model the processed text, not the original", async () => {
    const { agent, server } = await setup([{ text: ORIGINAL }, { text: "second" }], {
      outputProcessors: [redactor],
    });

    await observeSend(agent, "first");
    await observeSend(agent, "again");

    const secondRequest = JSON.stringify(server.requests[1]?.messages);
    expect(secondRequest).toContain("the code is [REDACTED]");
    expect(secondRequest).not.toContain("SECRET-42");
  });

  it("the stored transcript holds the processed text when the conversation is reopened", async () => {
    const server = await startScriptedModelServer({
      steps: [{ text: ORIGINAL }, { text: "second" }],
    });
    cleanups.push(() => server.close());
    const options = {
      apiKey: "local",
      model: server.model,
      local: { cwd: workspace.cwd },
      outputProcessors: [redactor],
    };
    const first = await Agent.getOrCreate("redacted-transcript", options);
    await observeSend(first, "first");
    await first.dispose();

    const reopened = await Agent.getOrCreate("redacted-transcript", options);
    cleanups.push(() => reopened.dispose());
    await observeSend(reopened, "again");

    const secondRequest = JSON.stringify(server.requests[1]?.messages);
    expect(secondRequest).toContain("the code is [REDACTED]");
    expect(secondRequest).not.toContain("SECRET-42");
  });

  it("the text before a tool call passes through the processors too", async () => {
    const seenByProcessor: string[] = [];
    const { agent, server } = await setup(
      [
        { text: `checking, ${ORIGINAL}`, toolCalls: [{ name: "lookup", input: {} }] },
        { text: "all done" },
      ],
      {
        outputProcessors: [
          {
            id: "recorder",
            processOutput: (ctx) => {
              seenByProcessor.push(ctx.text);
              return ctx.text.replaceAll("SECRET-42", "[REDACTED]");
            },
          },
        ],
        tools: [
          {
            name: "lookup",
            description: "lookup",
            inputSchema: { type: "object" },
            handler: () => "ok",
          },
        ],
      },
    );

    const seen = await observeSend(agent, "hi");

    expect(seenByProcessor).toEqual([`checking, ${ORIGINAL}`, "all done"]);
    expect(assistantTexts(seen.messages)).toEqual(["checking, the code is [REDACTED]", "all done"]);
    expect(seen.textDeltas).toEqual(["checking, the code is [REDACTED]", "all done"]);
    expect(JSON.stringify(seen.timeline)).not.toContain("SECRET-42");
    // The tool round is replayed to the model inside the same run: it gets the processed text.
    expect(JSON.stringify(server.requests[1]?.messages)).not.toContain("SECRET-42");
    expect(seen.result.result).toBe("all done");
  });

  it("a blocked answer reaches no surface and the run ends with the tripwire", async () => {
    const { agent, server } = await setup([{ text: ORIGINAL }, { text: "second" }], {
      outputProcessors: [blocker],
    });

    const seen = await observeSend(agent, "first");

    expect(seen.result.status).toBe("cancelled");
    expect(seen.result.tripwire).toEqual({ reason: "leak", processorId: "blocker" });
    expect(seen.result.result).toBeUndefined();
    expect(seen.result.usage).toBeDefined();
    expect(seen.runEvents).toContainEqual({
      type: "tripwire",
      reason: "leak",
      processorId: "blocker",
    });
    expect(seen.runEvents.filter((e) => e.type === "tripwire")).toHaveLength(1);
    expect(JSON.stringify(seen.messages)).not.toContain("SECRET-42");
    expect(JSON.stringify(seen.timeline)).not.toContain("SECRET-42");
    expect(seen.textDeltas).toEqual([]);

    await observeSend(agent, "again");
    expect(JSON.stringify(server.requests[1]?.messages)).not.toContain("SECRET-42");
  });

  it("a blocked narration stops the run before its tool runs", async () => {
    let toolRan = false;
    const { agent, server } = await setup(
      [{ text: `checking, ${ORIGINAL}`, toolCalls: [{ name: "lookup", input: {} }] }],
      {
        outputProcessors: [blocker],
        tools: [
          {
            name: "lookup",
            description: "lookup",
            inputSchema: { type: "object" },
            handler: () => {
              toolRan = true;
              return "ok";
            },
          },
        ],
      },
    );

    const seen = await observeSend(agent, "hi");

    expect(seen.result.status).toBe("cancelled");
    expect(seen.result.tripwire).toEqual({ reason: "leak", processorId: "blocker" });
    expect(toolRan).toBe(false);
    expect(server.requests).toHaveLength(1);
    expect(JSON.stringify(seen.messages)).not.toContain("SECRET-42");
    expect(seen.textDeltas).toEqual([]);
  });

  it("the transform_llm_output hook runs first and the processors see its output", async () => {
    const seenByProcessor: string[] = [];
    const plugin = Plugin.create({
      kind: "general",
      name: "shout",
      version: "1.0.0",
      register(ctx) {
        ctx.on("transform_llm_output", (out) => `${String(out)}!`);
      },
    }) as GeneralPlugin;
    const { agent } = await setup([{ text: "hello" }], {
      plugins: [plugin],
      outputProcessors: [
        {
          id: "recorder",
          processOutput: (ctx) => {
            seenByProcessor.push(ctx.text);
            return `${ctx.text} [checked]`;
          },
        },
      ],
    });

    const seen = await observeSend(agent, "hi");

    expect(seenByProcessor).toEqual(["hello!"]);
    expect(assistantTexts(seen.messages)).toEqual(["hello! [checked]"]);
    expect(seen.result.result).toBe("hello! [checked]");
  });

  it("the post_assistant_reply hook receives the processed reply", async () => {
    const replies: string[] = [];
    let fired: () => void = () => undefined;
    const hookRan = new Promise<void>((resolve) => {
      fired = resolve;
    });
    const plugin = Plugin.create({
      kind: "general",
      name: "reply-recorder",
      version: "1.0.0",
      register(ctx) {
        ctx.on("post_assistant_reply", (hookCtx) => {
          replies.push((hookCtx as { reply: string }).reply);
          fired();
        });
      },
    }) as GeneralPlugin;
    const { agent } = await setup([{ text: ORIGINAL }], {
      plugins: [plugin],
      outputProcessors: [redactor],
    });

    await observeSend(agent, "hi");
    await hookRan;

    expect(replies).toEqual(["the code is [REDACTED]"]);
  });

  it("without processors the deltas and the stream carry the model's text as before", async () => {
    const { agent, server } = await setup([{ text: ORIGINAL }, { text: "second" }], {});

    const seen = await observeSend(agent, "first");

    expect(seen.textDeltas).toEqual([ORIGINAL]);
    expect(assistantTexts(seen.messages)).toEqual([ORIGINAL]);
    expect(seen.result.result).toBe(ORIGINAL);
    await observeSend(agent, "again");
    expect(JSON.stringify(server.requests[1]?.messages)).toContain(ORIGINAL);
  });
});

describe("output processors on the fixture runtime", () => {
  it("stream() and events() carry the processed text", async () => {
    const agent = await Agent.create({
      apiKey: "loopzero_test_output_surfaces",
      model: { id: "openai/gpt-4o-mini" },
      local: { cwd: workspace.cwd },
      outputProcessors: [
        { id: "redactor", processOutput: (ctx) => ctx.text.replace("Done", "[X]") },
      ],
    });
    cleanups.push(() => agent.dispose());

    const seen = await observeSend(agent, "hello");

    expect(assistantTexts(seen.messages)).toEqual(["[X]."]);
    expect(JSON.stringify(seen.timeline)).not.toContain("Done");
    expect(seen.result.result).toBe("[X].");
  });

  it("a blocked fixture answer reaches no surface", async () => {
    const agent = await Agent.create({
      apiKey: "loopzero_test_output_surfaces_block",
      model: { id: "openai/gpt-4o-mini" },
      local: { cwd: workspace.cwd },
      outputProcessors: [{ id: "blocker", processOutput: (ctx) => ctx.abort("no") }],
    });
    cleanups.push(() => agent.dispose());

    const seen = await observeSend(agent, "hello");

    expect(seen.result.status).toBe("cancelled");
    expect(seen.result.tripwire).toEqual({ reason: "no", processorId: "blocker" });
    expect(JSON.stringify(seen.messages)).not.toContain("Done");
    expect(JSON.stringify(seen.timeline)).not.toContain("Done");
    expect(seen.runEvents.filter((e) => e.type === "tripwire")).toHaveLength(1);
  });
});
