import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DecisionEvaluateTool } from "../../src/decision.js";
import { createDecisionEvaluateToolWith } from "../../src/decision-evaluate-tool.js";
import type { DecisionAgentDeps } from "../../src/decision-evaluation.js";
import { DecisionRequestError } from "../../src/decision-evaluation.js";
import { Agent, ConfigurationError } from "../../src/index.js";
import {
  decisionToolsForRun,
  validateDecisionSettings,
} from "../../src/internal/decision/decision-tool-for-agent.js";
import { buildRunToolCatalogInput } from "../../src/internal/local-agent/real-local-run-tools.js";
import {
  type AgentFacadePort,
  getAgentFacade,
  setAgentFacade,
} from "../../src/internal/runtime/registry/agent-factory-registry.js";
import type { AgentOptions, CustomTool, SDKAgent } from "../../src/types/agent.js";

/** Records every short-lived agent and answers each send through the `answer` tool. */
function answeringDeps(answer: unknown): DecisionAgentDeps & {
  created: AgentOptions[];
  signals: unknown[];
} {
  const created: AgentOptions[] = [];
  const signals: unknown[] = [];
  return {
    created,
    signals,
    create: async (options) => {
      created.push(options);
      const tool = options.tools?.find((t) => t.name === "answer");
      return {
        agentId: `answering-${created.length}`,
        send: async (_message: string, sendOptions?: { signal?: AbortSignal }) => {
          signals.push(sendOptions?.signal);
          return {
            wait: async () => {
              await tool?.handler(answer as Record<string, unknown>);
              return { status: "finished", usage: { inputTokens: 1, outputTokens: 1 } };
            },
          };
        },
        dispose: async () => {},
      } as unknown as SDKAgent;
    },
    delete: async () => {},
  };
}

async function rejectionOf(promise: unknown): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("decision_evaluate tool", () => {
  it("answers a choice call with the validated JSON the agent reads", async () => {
    const deps = answeringDeps({ value: "billing", reason: "Refund." });
    const tool = createDecisionEvaluateToolWith({ model: "m/x" }, async () => deps);
    const out = await tool.handler({
      kind: "choice",
      question: "Which team?",
      context: "Please refund my invoice",
      options: ["billing", "support"],
    });
    expect(JSON.parse(out as string)).toEqual({
      kind: "choice",
      value: "billing",
      reason: "Refund.",
      model: "m/x",
    });
  });

  it("declares its name and a schema that requires kind and question", () => {
    const tool = createDecisionEvaluateToolWith({ model: "m/x" }, async () => answeringDeps(null));
    expect(tool.name).toBe("decision_evaluate");
    expect(tool.inputSchema).toMatchObject({ required: ["kind", "question"] });
  });

  it("passes the run's cancellation signal to the decision run", async () => {
    const deps = answeringDeps({ value: true, reason: "r" });
    const tool = createDecisionEvaluateToolWith({ model: "m/x" }, async () => deps);
    const controller = new AbortController();
    await tool.handler({ kind: "boolean", question: "q" }, { signal: controller.signal });
    expect(deps.signals).toEqual([controller.signal]);
  });

  it("refuses a score call without bounds as DecisionRequestError before any model call", async () => {
    const deps = answeringDeps({ value: 1, reason: "r" });
    const tool = createDecisionEvaluateToolWith({ model: "m/x" }, async () => deps);
    const error = await rejectionOf(tool.handler({ kind: "score", question: "q" }));
    expect(error).toBeInstanceOf(DecisionRequestError);
    expect(deps.created).toHaveLength(0);
  });

  it("surfaces an answer outside the options as an error, never as a value", async () => {
    const deps = answeringDeps({ value: "sales", reason: "r" });
    const tool = createDecisionEvaluateToolWith({ model: "m/x", maxRetries: 0 }, async () => deps);
    const error = await rejectionOf(
      tool.handler({ kind: "choice", question: "q", options: ["billing", "support"] }),
    );
    expect((error as Error).message).toContain('"sales" is not one of');
  });

  it("refuses an invalid maxRetries when the tool is created", () => {
    expect(() => DecisionEvaluateTool.create({ model: "m/x", maxRetries: 9 })).toThrow(
      DecisionRequestError,
    );
  });
});

describe("AgentOptions.decisions", () => {
  let original: AgentFacadePort;
  let deps: ReturnType<typeof answeringDeps>;

  beforeEach(() => {
    original = getAgentFacade();
    deps = answeringDeps({ value: false, reason: "r" });
    setAgentFacade({ ...original, create: deps.create, delete: deps.delete });
  });
  afterEach(() => {
    setAgentFacade(original);
  });

  async function modelAnswering(tools: CustomTool[]): Promise<unknown> {
    await tools[0]?.handler({ kind: "boolean", question: "q" });
    return deps.created[0]?.model;
  }

  it("adds no tool when decisions is not set", () => {
    expect(decisionToolsForRun({ model: "agent/model" }, { id: "agent/model" })).toEqual([]);
  });

  it("answers with decisions.model when it is set", async () => {
    const tools = decisionToolsForRun(
      { model: "agent/model", decisions: { model: "decision/model" } },
      { id: "agent/model" },
    );
    expect(await modelAnswering(tools)).toBe("decision/model");
  });

  it("falls back to the run's effective model when decisions.model is unset", async () => {
    const tools = decisionToolsForRun(
      { model: "agent/model", decisions: {} },
      { id: "send/override" },
    );
    expect(await modelAnswering(tools)).toEqual({ id: "send/override" });
  });

  it("falls back to the agent's model when the run has no effective model", async () => {
    const tools = decisionToolsForRun({ model: "agent/model", decisions: {} }, undefined);
    expect(await modelAnswering(tools)).toBe("agent/model");
  });

  it("forwards the agent's key, routing and first working directory to the decision run", async () => {
    const tools = decisionToolsForRun(
      {
        model: "agent/model",
        apiKey: "k",
        providers: { routes: {} } as AgentOptions["providers"],
        local: { cwd: ["/tmp/a", "/tmp/b"] },
        decisions: {},
      },
      undefined,
    );
    await modelAnswering(tools);
    expect(deps.created[0]).toMatchObject({ apiKey: "k", local: { cwd: "/tmp/a" } });
    expect(deps.created[0]?.providers).toEqual({ routes: {} });
  });

  it("throws decision_model_missing when no model can answer", () => {
    expect(() => decisionToolsForRun({ decisions: {} }, undefined)).toThrow(
      expect.objectContaining({ code: "decision_model_missing" }),
    );
  });

  it("puts decision_evaluate in the run's tool catalog", () => {
    const catalog = buildRunToolCatalogInput({
      agentOptions: { model: "agent/model", decisions: {} },
      sendOptions: undefined,
      pluginManager: undefined,
      subagents: undefined,
      effectiveModel: { id: "agent/model" },
    });
    expect(catalog.customTools?.map((t) => t.name)).toEqual(["decision_evaluate"]);
  });

  it.each([
    ["a non-object", "fast", "decisions must be an object"],
    ["a bad retry budget", { maxRetries: -1 }, "decisions.maxRetries must be an integer"],
    ["an empty model id", { model: "" }, "non-empty"],
  ])("refuses %s at validation", (_label, decisions, message) => {
    expect(() => validateDecisionSettings({ decisions } as unknown as AgentOptions)).toThrow(
      message,
    );
  });

  it("refuses decisions next to a caller tool already named decision_evaluate", () => {
    const tool = {
      name: "decision_evaluate",
      description: "d",
      inputSchema: {},
      handler: () => "",
    };
    expect(() => validateDecisionSettings({ decisions: {}, tools: [tool] })).toThrow(
      ConfigurationError,
    );
  });

  it("refuses decisions on a cloud agent", () => {
    expect(() =>
      validateDecisionSettings({ decisions: {}, cloud: {} as AgentOptions["cloud"] }),
    ).toThrow("local-only");
  });

  it("is checked by Agent.create, before the agent exists", async () => {
    const error = await rejectionOf(
      Agent.create({
        model: "agent/model",
        apiKey: "sk-test",
        local: { cwd: "/tmp" },
        decisions: { maxRetries: 99 },
      }),
    );
    expect(error).toMatchObject({ code: "invalid_decision_settings" });
  });
});
