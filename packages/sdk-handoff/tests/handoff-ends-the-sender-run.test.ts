import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type SDKAgent } from "loopzero-sdk";
import { type ScriptedStep, startScriptedModelServer } from "loopzero-sdk/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Handoff } from "../src/handoff.js";

/* The receiver answers the user: once it has, the sender's model is not called again. */

let cwd: string;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "loopzero-handoff-"));
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await rm(cwd, { recursive: true, force: true });
});

async function agentOn(
  steps: readonly ScriptedStep[],
  name: string,
  targets: SDKAgent[] = [],
): Promise<{ agent: SDKAgent; assertConsumed: () => void }> {
  const server = await startScriptedModelServer({ steps });
  const agent = await Agent.create({
    apiKey: "local",
    agentId: `${name}-${randomUUID()}`,
    name,
    model: server.model,
    local: { cwd, sessionDir: join(cwd, "sessions") },
    ...(targets.length === 0
      ? {}
      : {
          plugins: [
            Handoff.asPlugin({
              targets: targets.map((t) => Handoff.create(t, { toolName: "transfer_to_billing" })),
            }),
          ],
        }),
  });
  cleanups.push(async () => {
    await agent.dispose();
    await server.close();
  });
  return { agent, assertConsumed: () => server.assertConsumed() };
}

const transfer: ScriptedStep = {
  toolCalls: [{ name: "transfer_to_billing", input: { reason: "invoice" } }],
};

it("finishes with the receiver's answer and no further turn of the sender", async () => {
  const billing = await agentOn([{ text: "Billing answer" }], "billing");
  const support = await agentOn([transfer], "support", [billing.agent]);

  const result = await (await support.agent.send("Invoice?")).wait();

  expect(result).toMatchObject({ status: "finished", result: "Billing answer" });
  support.assertConsumed();
  billing.assertConsumed();
});

it("gives the turn back to the sender when the receiver fails", async () => {
  const billing = await agentOn([{ error: { status: 400 } }], "billing");
  const support = await agentOn([transfer, { text: "Support answer" }], "support", [billing.agent]);

  const result = await (await support.agent.send("Invoice?")).wait();

  expect(result).toMatchObject({ status: "finished", result: "Support answer" });
  support.assertConsumed();
});
