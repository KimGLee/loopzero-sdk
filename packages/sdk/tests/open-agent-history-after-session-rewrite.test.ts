/**
 * `Agent.compact` and `Agent.injectSessionTurn` rewrite the transcript on disk and drop the
 * in-memory session cache. An agent that stays open must read the rewritten transcript on its next
 * send, the same history a disposed and reopened agent would see. Before the fix the cache was
 * filled only at agent init, so the open agent's next request carried the system prompt and the new
 * user message, with no history at all.
 *
 * The assertions read what reaches the provider: a loopback OpenAI-compatible server records every
 * chat request body.
 */

import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent, type SDKAgent } from "../src/index.js";
import { COMPACT_SUMMARY_MARKER } from "../src/internal/session/compact-session.js";
import { type LocalHttpServer, startLocalHttpServer } from "./helpers/local-http-server.js";
import { useTempCwd } from "./helpers/temp-workspace.js";

useTempCwd("loopzero-open-agent-rewrite-");

const STUB_KEY = `sk-test-${"0".repeat(40)}`;

interface ChatBody {
  messages?: Array<{ role: string; content: unknown }>;
}

function replyWithText(response: ServerResponse, text: string): void {
  const records = [
    { choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } },
  ];
  response.statusCode = 200;
  response.setHeader("content-type", "text/event-stream");
  for (const r of records) response.write(`data: ${JSON.stringify(r)}\n\n`);
  response.end("data: [DONE]\n\n");
}

let stub: LocalHttpServer;

beforeEach(async () => {
  let count = 0;
  stub = await startLocalHttpServer((request, response) => {
    if (!request.url.endsWith("/chat/completions")) {
      response.statusCode = 404;
      response.end();
      return;
    }
    count += 1;
    replyWithText(response, `reply-${count}`);
  });
});

afterEach(async () => {
  await stub.close();
});

function chatBodies(): ChatBody[] {
  return stub.requests
    .filter((r) => r.url.endsWith("/chat/completions"))
    .map((r) => r.body as ChatBody);
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part?.text === "string" ? (part.text as string) : ""))
    .join("");
}

/** The non-system messages of a request, as `role: text` lines. */
function conversationOf(body: ChatBody | undefined): string[] {
  return (body?.messages ?? [])
    .filter((m) => m.role !== "system")
    .map((m) => `${m.role}: ${textOf(m.content)}`);
}

async function openAgentWithTwoTurns(agentId: string): Promise<SDKAgent> {
  const agent = await Agent.getOrCreate(agentId, {
    apiKey: STUB_KEY,
    model: { id: "openai/stub", url: `${stub.url}/v1` },
    local: { cwd: process.cwd() },
  });
  for (const message of ["first question", "second question"]) {
    const run = await agent.send(message);
    await run.wait();
  }
  return agent;
}

async function sendAndWait(agent: SDKAgent, message: string): Promise<void> {
  const run = await agent.send(message);
  await run.wait();
}

describe("an agent that stays open after its transcript is rewritten", () => {
  it("sends the compacted history on the next send after Agent.compact", async () => {
    const agentId = "open-agent-after-compact";
    const agent = await openAgentWithTwoTurns(agentId);
    try {
      await Agent.compact(agentId, { summarize: () => Promise.resolve("SUMMARY") });
      await sendAndWait(agent, "third question");

      const bodies = chatBodies();
      expect(bodies, "three sends reach the provider").toHaveLength(3);
      const third = conversationOf(bodies[2]);
      expect(third.join("\n")).toContain("first question");
      expect(third.join("\n")).toContain("second question");
      expect(third.join("\n")).toContain(COMPACT_SUMMARY_MARKER);
      expect(third.join("\n")).toContain("SUMMARY");
      expect(third.at(-1)).toBe("user: third question");
    } finally {
      await agent.dispose();
    }
  });

  it("sends the injected turn and the earlier history on the next send after Agent.injectSessionTurn", async () => {
    const agentId = "open-agent-after-inject";
    const agent = await openAgentWithTwoTurns(agentId);
    try {
      await Agent.injectSessionTurn(agentId, {
        userText: "injected question",
        assistantText: "injected answer",
      });
      await sendAndWait(agent, "third question");

      const bodies = chatBodies();
      expect(bodies, "three sends reach the provider").toHaveLength(3);
      expect(conversationOf(bodies[2])).toEqual([
        "user: first question",
        "assistant: reply-1",
        "user: second question",
        "assistant: reply-2",
        "user: injected question",
        "assistant: injected answer",
        "user: third question",
      ]);
    } finally {
      await agent.dispose();
    }
  });
});
