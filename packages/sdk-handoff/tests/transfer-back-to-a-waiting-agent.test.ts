import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type SDKAgent } from "loopzero-sdk";
import { startScriptedModelServer } from "loopzero-sdk/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Handoff } from "../src/handoff.js";

/*
 * A real agent runs one send at a time. An agent that transferred the work is still running while
 * its receiver works, so a transfer back to it can never start: it has to be refused, and the
 * refusal has to reach the receiver's model as a failed call so every run can finish.
 */

let cwd: string;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "loopzero-handoff-back-"));
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await rm(cwd, { recursive: true, force: true });
});

const transferTo = (agentId: string) => ({
  toolCalls: [{ name: `transfer_to_${agentId}`, input: {} }],
});

function withinTwoSeconds<T>(work: Promise<T>): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error("the run did not finish within 2s")), 2000).unref();
    }),
  ]);
}

it("refuses a transfer back to an agent still waiting in the chain, and every run finishes", async () => {
  const server = await startScriptedModelServer({
    steps: [transferTo("b"), transferTo("a"), { text: "b answers by itself" }],
  });
  const make = (agentId: string, target: SDKAgent) =>
    Agent.create({
      agentId,
      model: server.model,
      apiKey: "local",
      local: { cwd, sessionDir: join(cwd, "sessions") },
      plugins: [Handoff.asPlugin({ parentAgentId: agentId, targets: [Handoff.create(target)] })],
    });
  let a: SDKAgent | undefined;
  const proxyToA = {
    agentId: "a",
    send: (...args: Parameters<SDKAgent["send"]>) => (a as SDKAgent).send(...args),
  } as unknown as SDKAgent;
  const b = await make("b", proxyToA);
  a = await make("a", b);
  cleanups.push(async () => {
    await a?.dispose();
    await b.dispose();
    await server.close();
  });

  const run = await a.send("go");
  const result = await withinTwoSeconds(run.wait());

  expect(result).toMatchObject({ status: "finished", result: "b answers by itself" });
  expect(server.requests).toHaveLength(3);
  expect(JSON.stringify(server.requests[2])).toContain("goes back to an agent still waiting");
});
