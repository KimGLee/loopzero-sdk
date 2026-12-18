import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type SDKAgent } from "loopzero-sdk";
import { startScriptedModelServer } from "loopzero-sdk/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Handoff, handoffTo } from "../src/handoff.js";
import { HandoffPairLoopError } from "../src/types/handoff.js";

/*
 * `parentAgentId` names the host in the chain trace, and nothing forces it to equal the host's
 * agentId. The host is still running the send that made the transfer, so a transfer back to it by
 * its real agentId has to be refused just as one by the name the trace uses.
 */

let cwd: string;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "loopzero-handoff-host-id-"));
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await rm(cwd, { recursive: true, force: true });
});

function withinTwoSeconds<T>(work: Promise<T>): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error("the run did not finish within 2s")), 2000).unref();
    }),
  ]);
}

it("refuses a transfer back to the host when its parentAgentId differs from its agentId", async () => {
  const call = (name: string) => ({ toolCalls: [{ name, input: {} }] });
  const server = await startScriptedModelServer({
    steps: [call("transfer_to_billing"), call("back"), { text: "billing answers by itself" }],
  });
  const local = { cwd, sessionDir: join(cwd, "sessions") };
  const returnErrors: unknown[] = [];
  let support: SDKAgent | undefined;
  const billing: SDKAgent = await Agent.create({
    agentId: "billing",
    name: "billing",
    model: server.model,
    apiKey: "local",
    local,
    tools: [
      {
        name: "back",
        description: "Return to support",
        inputSchema: { type: "object" },
        async handler() {
          try {
            return await handoffTo(billing, support as SDKAgent, "help");
          } catch (error) {
            returnErrors.push(error);
            throw error;
          }
        },
      },
    ],
  });
  support = await Agent.create({
    agentId: "support",
    name: "support",
    model: server.model,
    apiKey: "local",
    local,
    plugins: [Handoff.asPlugin({ parentAgentId: "support-desk", targets: [billing] })],
  });
  cleanups.push(async () => {
    await support?.dispose();
    await billing.dispose();
    await server.close();
  });

  const run = await support.send("Invoice?");
  const result = await withinTwoSeconds(run.wait());

  expect(result).toMatchObject({ status: "finished", result: "billing answers by itself" });
  expect(returnErrors).toHaveLength(1);
  expect(returnErrors[0]).toBeInstanceOf(HandoffPairLoopError);
  expect(server.requests).toHaveLength(3);
});
