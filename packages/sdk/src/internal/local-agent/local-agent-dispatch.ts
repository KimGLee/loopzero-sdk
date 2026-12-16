/**
 * Dispatch helpers extracted from `LocalAgent` to keep its file under
 * G8 (≤400 LoC). Builds the args for real-LLM and fixture run paths.
 *
 * Internal module, not part of the public API.
 */

import type {
  AgentDefinition,
  AgentOptions,
  CustomTool,
  ModelSelection,
} from "../../types/agent.js";
import type { McpServerConfig } from "../../types/mcp.js";
import type { DeferredToolCall, Run, SDKUserMessage, SendOptions } from "../../types/run.js";
import type { MemoryToolSpec, SteerQueue } from "../agent-loop/types.js";
import { resolveCallerApiKey } from "../env.js";
import { readMcpServersFromFiles } from "../mcp/config-file.js";
import type { PersonalityPreset } from "../personality/types.js";
import type { PluginManager } from "../plugins/manager.js";
import { shouldUseRealLocalRuntime } from "../runtime/fixtures/fixture-mode.js";
import type { HooksExecutor } from "../runtime/hooks/hooks-executor.js";
import type { MemoryFact } from "../runtime/memory-glue/memory-store.js";
import { getSessionMessages } from "../session/index.js";
import { includesSetting } from "./local-agent-bootstrap.js";
import { createLocalRun } from "./local-run.js";
import { createRealLocalRun } from "./real-local-run.js";

export interface DispatchInputs {
  agentId: string;
  /** The `agent.send` span of the send being dispatched, when `LocalAgent.send` opened one. */
  sendSpan?: import("../telemetry/tracer.js").OTelSpan | undefined;
  model: ModelSelection | undefined;
  options: AgentOptions;
  workspaceCwd: string;
  hooksExecutor: HooksExecutor;
  pluginManager: PluginManager;
  resolvedSubagents: Record<string, AgentDefinition>;
  settingSourcesIncludeProject: boolean;
}

export function buildRealRunOptions(args: {
  inputs: DispatchInputs;
  message: string | SDKUserMessage;
  options: SendOptions;
  systemPrompt: string | undefined;
  priorMessages: ReadonlyArray<{ role: "user" | "assistant"; text: string }>;
  memoryTools: ReadonlyArray<MemoryToolSpec> | undefined;
  personalityToolWhitelist?: ReadonlyArray<string>;
  personalityName?: string;
  steerQueue?: SteerQueue;
  resumeCalls?: ReadonlyArray<DeferredToolCall>;
  skillTools?: ReadonlyArray<CustomTool> | undefined;
  fileMcpServers: Record<string, McpServerConfig>;
}): Parameters<typeof createRealLocalRun>[0] {
  return {
    agentId: args.inputs.agentId,
    sendSpan: args.inputs.sendSpan,
    model: args.inputs.model,
    message: args.message,
    agentOptions: args.inputs.options,
    subagents: args.inputs.resolvedSubagents,
    sendOptions: args.options,
    workspaceCwd: args.inputs.workspaceCwd,
    hooks: args.inputs.hooksExecutor,
    pluginManager: args.inputs.pluginManager,
    ...(args.systemPrompt !== undefined ? { systemPrompt: args.systemPrompt } : {}),
    ...(args.options.onStep !== undefined ? { onStep: args.options.onStep } : {}),
    ...(args.options.onDelta !== undefined ? { onDelta: args.options.onDelta } : {}),
    ...(args.priorMessages.length > 0 ? { priorMessages: args.priorMessages } : {}),
    ...(args.memoryTools !== undefined && args.memoryTools.length > 0
      ? { memoryTools: args.memoryTools }
      : {}),
    ...(args.personalityToolWhitelist !== undefined
      ? { personalityToolWhitelist: args.personalityToolWhitelist }
      : {}),
    ...(args.personalityName !== undefined ? { personalityName: args.personalityName } : {}),
    ...(args.steerQueue !== undefined ? { steerQueue: args.steerQueue } : {}),
    ...(args.resumeCalls !== undefined ? { resumeCalls: args.resumeCalls } : {}),
    skillTools: args.skillTools,
    fileMcpServers: args.fileMcpServers,
  };
}

export async function createFixtureRunHelper(args: {
  inputs: DispatchInputs;
  message: string | SDKUserMessage;
  options: SendOptions;
  systemPrompt: string | undefined;
  memoryFacts: ReadonlyArray<MemoryFact>;
  fileMcpServers: Record<string, McpServerConfig>;
}): Promise<Run> {
  const sessionMessages = getSessionMessages(args.inputs.agentId);
  return createLocalRun({
    agentId: args.inputs.agentId,
    model: args.inputs.model,
    message: args.message,
    agentOptions: args.inputs.options,
    sendOptions: args.options,
    workspaceCwd: args.inputs.workspaceCwd,
    subagents: args.inputs.resolvedSubagents,
    settingSourcesIncludeProject: args.inputs.settingSourcesIncludeProject,
    memoryFacts: [...args.memoryFacts],
    sessionMessages,
    projectMcpServers: args.fileMcpServers,
    ...(args.systemPrompt !== undefined ? { systemPrompt: args.systemPrompt } : {}),
  });
}

/** The provider a model id names before its first slash (`openrouter/x/y` is `openrouter`), if any. */
function providerPrefixOf(model: AgentOptions["model"]): string | undefined {
  const id = typeof model === "string" ? model : model?.id;
  const slash = id?.indexOf("/") ?? -1;
  return slash > 0 ? id?.slice(0, slash) : undefined;
}

export async function dispatchLocalRun(args: {
  inputs: DispatchInputs;
  message: string | SDKUserMessage;
  sendOptions: SendOptions;
  systemPrompt: string | undefined;
  memoryFacts: ReadonlyArray<MemoryFact>;
  priorMessages: ReadonlyArray<{ role: "user" | "assistant"; text: string }>;
  memoryTools: ReadonlyArray<MemoryToolSpec> | undefined;
  activePreset: PersonalityPreset | undefined;
  steerQueue?: SteerQueue;
  resumeCalls?: ReadonlyArray<DeferredToolCall>;
  /** `skills.search` tools for this send; the fixture runtime has no tool loop and ignores them. */
  skillTools?: ReadonlyArray<CustomTool> | undefined;
}): Promise<Run> {
  // A pool given without `apiKey` is the caller's credential too: without it the run below would
  // go to the fixture responder and answer with no provider call (getloopscale/loopzero-sdk#2).
  const { apiKey: explicitKey, model, providers } = args.inputs.options;
  const apiKey = resolveCallerApiKey(explicitKey, providers?.apiKeys, providerPrefixOf(model));
  const fileMcpServers = await readMcpServersFromFiles(args.inputs.workspaceCwd, {
    project: args.inputs.settingSourcesIncludeProject,
    user: includesSetting(args.inputs.options, "user"),
  });
  if (shouldUseRealLocalRuntime(apiKey)) {
    return createRealLocalRun(
      buildRealRunOptions({
        inputs: args.inputs,
        message: args.message,
        options: args.sendOptions,
        systemPrompt: args.systemPrompt,
        priorMessages: args.priorMessages,
        memoryTools: args.memoryTools,
        ...(args.steerQueue !== undefined ? { steerQueue: args.steerQueue } : {}),
        ...(args.resumeCalls !== undefined ? { resumeCalls: args.resumeCalls } : {}),
        skillTools: args.skillTools,
        fileMcpServers,
        ...(args.activePreset?.tools !== undefined
          ? { personalityToolWhitelist: args.activePreset.tools }
          : {}),
        ...(args.activePreset !== undefined ? { personalityName: args.activePreset.name } : {}),
      }),
    );
  }
  return createFixtureRunHelper({
    inputs: args.inputs,
    message: args.message,
    options: args.sendOptions,
    systemPrompt: args.systemPrompt,
    memoryFacts: args.memoryFacts,
    fileMcpServers,
  });
}
