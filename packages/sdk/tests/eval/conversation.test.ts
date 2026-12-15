/** Rows that hold a conversation: what the agent is sent, what a scorer sees, and the judge over it. */
import { afterEach, describe, expect, it } from "vitest";
import type { ScoreContext } from "../../src/eval.js";
import { Eval, Scorers } from "../../src/eval.js";
import {
  getAgentFacade,
  setAgentFacade,
} from "../../src/internal/runtime/registry/agent-factory-registry.js";
import type { AgentOptions, SDKAgent } from "../../src/types/agent.js";

const original = getAgentFacade();
afterEach(() => setAgentFacade(original));

const judge = {
  model: { id: "judge" },
  apiKey: "k",
  criteria: "Never contradicts an earlier answer.",
};

/** Answers each message from `replies`; a missing one ends the run in error. */
function answering(replies: Record<string, string>) {
  const sent: string[] = [];
  const state = { cancels: 0, disposed: 0 };
  const agent = {
    agentId: "scripted",
    dispose: () => {
      state.disposed += 1;
      return Promise.resolve();
    },
    send: (message: string) => {
      sent.push(message);
      const result = replies[message];
      return Promise.resolve({
        id: `r${sent.length}`,
        events: async function* () {
          yield {
            kind: "message",
            message: {
              type: "tool_call",
              call_id: message,
              name: `for ${message}`,
              status: "done",
            },
          };
        },
        cancel: () => {
          state.cancels += 1;
          return Promise.resolve();
        },
        wait: () => {
          if (result === "hang") return new Promise(() => {});
          return Promise.resolve(
            result === undefined
              ? { status: "error", error: new Error(`no reply to ${message}`) }
              : { status: "finished", result },
          );
        },
      });
    },
  } as unknown as SDKAgent;
  return { agent, sent, state };
}

/** A judge that does its job by reading: it fails a transcript holding both `says` and `denies`. */
function contradictionJudge(says: string, denies: string): void {
  const prompt = async (message: string) => {
    const contradicts = message.includes(says) && message.includes(denies);
    const reply = { score: contradicts ? 0 : 1, reason: contradicts ? "contradiction" : "fine" };
    return { status: "finished", result: JSON.stringify(reply) };
  };
  setAgentFacade({ ...original, prompt: prompt as never });
}

const row = { input: "Are refunds free?", followUps: ["And after 30 days?", "So what do I pay?"] };

describe("a row with follow-up messages", () => {
  it("multi turn judge fails a conversation that contradicts an earlier turn", async () => {
    contradictionJudge("Refunds are always free.", "A refund costs 10 dollars.");
    const score = async (last: string) => {
      const { agent } = answering({
        "Are refunds free?": "Refunds are always free.",
        "And after 30 days?": "The same.",
        "So what do I pay?": last,
      });
      const run = await Eval.create({
        name: "refunds",
        dataset: [row],
        scorers: [Scorers.judgedConversation(judge)],
        agent,
      }).run();
      return run.rows[0]?.scores[0];
    };
    expect(await score("A refund costs 10 dollars.")).toEqual({
      name: "judged-conversation",
      score: 0,
      reason: "contradiction",
    });
    expect(await score("Nothing.")).toMatchObject({ score: 1 });
  });

  it("sends the messages in order and gives the scorer the whole conversation", async () => {
    const { agent, sent } = answering({ a: "1", b: "2" });
    let seen: ScoreContext | undefined;
    let output = "";
    const run = await Eval.create({
      name: "order",
      dataset: [{ input: "a", followUps: ["b"] }],
      scorers: [
        (text, _expected, context) => {
          output = text;
          seen = context;
          return { score: 1 };
        },
      ],
      agent,
    }).run();
    const conversation = [
      { role: "user", text: "a" },
      { role: "assistant", text: "1" },
      { role: "user", text: "b" },
      { role: "assistant", text: "2" },
    ];
    expect(sent).toEqual(["a", "b"]);
    expect(output).toBe("2");
    expect(seen?.conversation).toEqual(conversation);
    expect(seen?.toolCalls.map((c) => c.name)).toEqual(["for a", "for b"]);
    expect(run.rows[0]?.conversation).toEqual(conversation);
  });

  it("uses one fresh agent per row with AgentOptions, and disposes it", async () => {
    const built: ReturnType<typeof answering>[] = [];
    setAgentFacade({
      ...original,
      create: (async (_options: AgentOptions) => {
        const next = answering({ a: "1", b: "2", c: "3" });
        built.push(next);
        return next.agent;
      }) as never,
    });
    const run = await Eval.create({
      name: "fresh",
      dataset: [{ input: "a", followUps: ["b"] }, { input: "c" }],
      scorers: [() => ({ score: 1 })],
      agent: { apiKey: "k", model: { id: "m" } },
      concurrency: 1,
    }).run();
    expect(run.aggregate.errorRows).toBe(0);
    expect(built.map((b) => b.sent)).toEqual([["a", "b"], ["c"]]);
    expect(built.map((b) => b.state.disposed)).toEqual([1, 1]);
  });

  it("stops at the first message that fails, and keeps what was said", async () => {
    const { agent, sent } = answering({ a: "1", c: "3" });
    const run = await Eval.create({
      name: "stops",
      dataset: [{ input: "a", followUps: ["b", "c"] }],
      scorers: [() => ({ score: 1 })],
      agent,
    }).run();
    expect(sent).toEqual(["a", "b"]);
    expect(run.rows[0]).toMatchObject({ error: "no reply to b", meanScore: 0 });
    expect(run.rows[0]?.conversation?.map((t) => t.text)).toEqual(["a", "1", "b"]);
  });

  it("counts the item timeout over the whole conversation", async () => {
    const { agent, state } = answering({ a: "1", b: "hang" });
    const run = await Eval.create({
      name: "slow",
      dataset: [{ input: "a", followUps: ["b"] }],
      scorers: [() => ({ score: 1 })],
      agent,
      itemTimeoutMs: 80,
    }).run();
    expect(run.rows[0]?.error).toBe("item timed out after 80ms");
    expect(state.cancels).toBe(1);
  });
});

describe("a row with one message", () => {
  it("is judged as a single exchange, and its result has no conversation", async () => {
    contradictionJudge("Are refunds free?", "Refunds are always free.");
    const { agent } = answering({ "Are refunds free?": "Refunds are always free." });
    const run = await Eval.create({
      name: "single",
      dataset: [{ input: "Are refunds free?" }],
      scorers: [Scorers.judgedConversation(judge)],
      agent,
    }).run();
    // The judge saw both sides of the exchange.
    expect(run.rows[0]?.scores[0]?.score).toBe(0);
    expect(run.rows[0]).not.toHaveProperty("conversation");
    expect(run.rows[0]).not.toHaveProperty("followUps");
  });
});
