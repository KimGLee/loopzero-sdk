import type { CustomTool, SDKAgent } from "loopzero-sdk";
import { describe, expect, it } from "vitest";
import { Handoff, handoffTo } from "../src/index.js";
import { buildHandoffTool } from "../src/internal/tool-injector.js";

/** Agents that answer by calling `act`, as a model that picks that tool would. */
function agentThat(agentId: string, act: () => Promise<string>): SDKAgent {
  const send = async () => ({
    id: "r",
    status: "finished",
    wait: async () => ({ id: "r", status: "finished", result: await act() }),
  });
  return { agentId, send } as unknown as SDKAgent;
}

const tool = (from: string, to: SDKAgent, maxDepth: number): CustomTool =>
  buildHandoffTool(from, Handoff.create(to), maxDepth);
const call = async (transfer: CustomTool): Promise<string> =>
  String(await transfer.handler({ reason: "x" }, {}));

describe("transfers made by the receiver of a transfer", () => {
  it("stop when two agents keep sending the work to each other", async () => {
    let hops = 0;
    const a: SDKAgent = agentThat("a", () => bounce("a", b));
    const b: SDKAgent = agentThat("b", () => bounce("b", a));
    const bounce = (from: string, to: SDKAgent) => {
      hops += 1;
      return hops > 12 ? Promise.resolve("never stopped") : call(tool(from, to, 5));
    };

    await expect(bounce("a", b)).rejects.toMatchObject({
      name: "HandoffPairLoopError",
      waitingChain: ["a", "b"],
    });
    expect(hops).toBe(2);
  });

  it("stop at the smallest depth limit of the chain, also through handoffTo", async () => {
    const reached: string[] = [];
    const d = agentThat("d", async () => "done");
    const c: SDKAgent = agentThat("c", () => {
      reached.push("c");
      return handoffTo(c, d, "go");
    });
    const b = agentThat("b", () => {
      reached.push("b");
      return call(tool("b", c, 5));
    });

    await expect(call(tool("a", b, 2))).rejects.toMatchObject({ name: "HandoffLoopError" });
    expect(reached).toEqual(["b", "c"]);
  });

  it("do not count against each other when they start from the same run", async () => {
    const b = agentThat("b", async () => "answer");
    const transfer = tool("a", b, 1);

    expect(await Promise.all([call(transfer), call(transfer)])).toEqual(["answer", "answer"]);
    expect(await call(transfer)).toBe("answer");
  });
});
