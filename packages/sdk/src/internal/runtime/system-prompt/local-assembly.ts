import { SkillReadTool } from "../../../define-skill-read-tool.js";
import { SkillSearchTool } from "../../../define-skill-search-tool.js";
import type {
  AgentOptions,
  CustomTool,
  ModelSelection,
  SkillSearchSettings,
  SystemPromptContext,
} from "../../../types/agent.js";
import { resolveCompatSources } from "../compat/compat-config-file.js";
import type { FileContextManager } from "../context/context-manager.js";
import type { MemoryFact } from "../memory-glue/memory-store.js";
import { binaryOnPath } from "../skills/binary-on-path.js";
import type { Skill } from "../skills/discover-skills.js";
import { DEFAULT_SKILL_SEARCH_RESULTS, planSkillDisclosure } from "../skills/skill-search.js";
import { SkillsManager } from "../skills/skills-manager.js";
import { validateSkillSearchSettings } from "../validation/on-demand-catalog.js";
import { reasoningActive } from "./native-reasoning.js";
import type { SystemPromptPipeline } from "./pipeline.js";
import type { SystemPromptAssemblyContext } from "./types.js";

/**
 * Bundles the per-agent state that the assembly helpers need without forcing
 * LocalAgent to expose private fields. Extracted from LocalAgent so the parent
 * class stays under the G8 LoC budget.
 *
 * @internal
 */
export interface LocalAssemblyInputs {
  agentId: string;
  workspaceCwd: string;
  model: ModelSelection | undefined;
  options: AgentOptions;
  context: FileContextManager | undefined;
  skillsManager: SkillsManager | undefined;
  /** SE22 — needed to build the per-send transient manager when `options.skills` is a resolver. */
  settingSourcesIncludeProject: boolean;
  systemPromptPipeline: SystemPromptPipeline;
}

/**
 * SE22 — resolve the effective skills for THIS send. A static
 * `SkillsSettings` object uses the create-time (base) manager unchanged; a
 * {@link import("../../../types/agent.js").SkillsResolver} function is evaluated
 * with the per-send context and drives a fresh transient manager. A throwing
 * resolver propagates (fail-fast, no silent fallback — Rule 8).
 *
 * @internal
 */
export async function resolveSendSkills(
  inputs: LocalAssemblyInputs,
  userText: string,
  memoryFacts: ReadonlyArray<MemoryFact>,
): Promise<ResolvedSendSkills> {
  const skills = inputs.options.skills;
  if (typeof skills !== "function") {
    return {
      manager: inputs.skillsManager,
      autoInject: skills?.autoInject ?? true,
      search: skills?.search,
    };
  }
  const settings = await skills({
    agentId: inputs.agentId,
    cwd: inputs.workspaceCwd,
    model: inputs.model,
    userMessage: userText,
    memory: memoryFacts.map((fact) => ({ text: fact.text })),
  });
  const manager = new SkillsManager(
    inputs.workspaceCwd,
    settings.enabled,
    inputs.settingSourcesIncludeProject,
    settings.skillsDir,
    settings.inline,
    resolveCompatSources(inputs.options, inputs.workspaceCwd),
    settings.bundledDirs,
    settings.userDir,
  );
  // `initialize()` skips the filesystem scan when project sources are off (fast
  // path — inline-only), so a per-send resolver is cheap for inline skills.
  await manager.initialize();
  // A resolver's answer crosses the same boundary `Agent.create()` checks for a static object.
  validateSkillSearchSettings(settings.search);
  return { manager, autoInject: settings.autoInject ?? true, search: settings.search };
}

/** The skills one send works with, after a resolver (if any) ran. @internal */
export interface ResolvedSendSkills {
  manager: SkillsManager | undefined;
  autoInject: boolean;
  /** `skills.search` for this send; absent ⇒ every visible skill is listed. */
  search: SkillSearchSettings | undefined;
}

/**
 * The skills the MODEL may learn about: the manager's list minus `disable-model-invocation` skills
 * and skills whose required binaries this host lacks. The `<skills>` block, `skill_search` and
 * `skill_read` all draw from this one list, so search cannot reveal what the block would hide.
 *
 * @internal
 */
export async function modelVisibleSkills(manager: SkillsManager | undefined): Promise<Skill[]> {
  const skills = manager !== undefined ? await manager.list() : [];
  return (
    skills
      // A disclosure rule, not an execution rule: `skills.get(name)` still resolves a hidden
      // skill, because a caller naming one has already made the decision this field keeps away
      // from the model.
      .filter((skill) => skill.disableModelInvocation !== true)
      // B-546 — a skill that declares a binary this host lacks would be offered and then fail.
      .filter(
        (skill) =>
          skill.requiresBins === undefined || skill.requiresBins.every((bin) => binaryOnPath(bin)),
      )
  );
}

/**
 * Build the base {@link SystemPromptContext} surfaced to a resolver function.
 * Resolves skills lazily — never throws when the manager is absent. The
 * effective manager defaults to the base one; the assembly path passes the
 * per-send resolved manager (SE22).
 *
 * @internal
 */
export async function buildSystemPromptContext(
  inputs: LocalAssemblyInputs,
  userText: string,
  memoryFacts: ReadonlyArray<MemoryFact>,
  manager: SkillsManager | undefined = inputs.skillsManager,
): Promise<SystemPromptContext> {
  const skills = await modelVisibleSkills(manager);
  return {
    agentId: inputs.agentId,
    cwd: inputs.workspaceCwd,
    model: inputs.model,
    // This is the ONLY place the model learns which skills exist, which is what makes
    // `disable-model-invocation` enforceable rather than decorative (see `modelVisibleSkills`).
    skills: skills.map((skill) => ({ name: skill.name, description: skill.description })),
    userMessage: userText,
    memory: memoryFacts.map((fact) => ({ text: fact.text })),
  };
}

/**
 * `skills.search` for one send: the block keeps only the always-listed skills, and the rest move
 * behind `skill_search` / `skill_read`, built over the same model-visible list. With search off,
 * every skill stays listed and no tool is added.
 */
async function discloseSkills(
  resolved: ResolvedSendSkills,
  listedRefs: SystemPromptContext["skills"],
): Promise<{
  listed: SystemPromptContext["skills"];
  unlistedCount: number;
  skillTools: CustomTool[];
}> {
  const visible = await modelVisibleSkills(resolved.manager);
  const disclosure = planSkillDisclosure(visible, resolved.search);
  if (!disclosure.searchActive) return { listed: listedRefs, unlistedCount: 0, skillTools: [] };
  const listedNames = new Set(disclosure.listed.map((skill) => skill.name));
  const maxResults = resolved.search?.maxResults ?? DEFAULT_SKILL_SEARCH_RESULTS;
  return {
    listed: listedRefs.filter((skill) => listedNames.has(skill.name)),
    unlistedCount: disclosure.unlistedCount,
    skillTools: [SkillSearchTool.create(visible, { maxResults }), SkillReadTool.create(visible)],
  };
}

/**
 * Build the full {@link SystemPromptAssemblyContext} that the pipeline
 * consumes, including the optional active-memory summary and context snapshot.
 *
 * @internal
 */
export interface AssemblyRequest {
  readonly inputs: LocalAssemblyInputs;
  readonly userText: string;
  readonly baseSystemPrompt: string | undefined;
  readonly memoryFacts: ReadonlyArray<MemoryFact>;
  readonly activeMemorySummary: string | undefined;
  /** T3 — the per-send in-scope file set that activates path-scoped rules. */
  readonly contextPaths?: readonly string[] | undefined;
  /**
   * This send's skills, already resolved for the custom `systemPrompt` function, so the resolver
   * runs once and the prompt function and the `<skills>` block see the same list.
   */
  readonly resolvedSkills?: ResolvedSendSkills | undefined;
}

export async function buildAssemblyContext({
  inputs,
  userText,
  baseSystemPrompt,
  memoryFacts,
  activeMemorySummary,
  contextPaths,
  resolvedSkills,
}: AssemblyRequest): Promise<PreparedAssembly> {
  // SE22 — resolve skills ONCE per send; the resolver (if any) runs here, before
  // assembly. `buildSystemPromptContext` receives the resolved manager so the
  // <skills> block reflects the per-send resolution.
  const resolved = resolvedSkills ?? (await resolveSendSkills(inputs, userText, memoryFacts));
  const baseCtx = await buildSystemPromptContext(inputs, userText, memoryFacts, resolved.manager);
  const disclosed = await discloseSkills(resolved, baseCtx.skills);
  const assemblyCtx: SystemPromptAssemblyContext = {
    ...baseCtx,
    skills: disclosed.listed,
    skillsAutoInject: resolved.autoInject,
    memoryAutoInject: inputs.options.memory?.autoInject ?? true,
  };
  if (disclosed.unlistedCount > 0) assemblyCtx.unlistedSkillCount = disclosed.unlistedCount;
  const skillTools = disclosed.skillTools;
  if (baseSystemPrompt !== undefined) assemblyCtx.baseSystemPrompt = baseSystemPrompt;
  if (activeMemorySummary !== undefined && activeMemorySummary.length > 0) {
    assemblyCtx.activeMemorySummary = activeMemorySummary;
  }
  // SE37 — inject the reasoning preamble when `reasoning: true` and the model is
  // not already reasoning natively (guard + one-time warn inside reasoningActive).
  if (reasoningActive(inputs.options.reasoning, inputs.model)) {
    assemblyCtx.reasoning = true;
  }
  if (inputs.context !== undefined) {
    // T3 — apply the per-send in-scope file set so path-scoped rules
    // (`.loopzero/rules/*.md`, `.cursor/rules/*.mdc` globs) activate for THIS
    // send. No-op when the scope is unchanged / never set (non-users pay nothing).
    await inputs.context.applyScope(contextPaths);
    const internal = inputs.context.internalAssemblySnapshot();
    assemblyCtx.contextSnapshot = { sources: internal.sources };
    if (internal.maxTokens !== undefined) assemblyCtx.contextMaxTokens = internal.maxTokens;
  }
  return { ctx: assemblyCtx, skillTools };
}

/**
 * The assembly context and the tools the send gains from it: `skill_search` and `skill_read` when
 * `skills.search` is active, otherwise none.
 *
 * @internal
 */
export interface PreparedAssembly {
  ctx: SystemPromptAssemblyContext;
  skillTools: CustomTool[];
}

/**
 * What one send's assembly produces: the system prompt and the skill tools that go with it. They
 * come from one skills resolution, so a resolver runs once and the prompt and the tools agree.
 *
 * @internal
 */
export interface AssembledSendPrompt {
  systemPrompt: string | undefined;
  skillTools: CustomTool[];
}

/** Assembles the system prompt and returns it together with the send's skill tools. @internal */
export async function assembleSendPrompt(request: AssemblyRequest): Promise<AssembledSendPrompt> {
  const { ctx, skillTools } = await buildAssemblyContext(request);
  return { systemPrompt: await request.inputs.systemPromptPipeline.assemble(ctx), skillTools };
}

/**
 * Convenience wrapper: build the assembly context and run it through the
 * pipeline in one call. Returns the final system-prompt string (or undefined
 * if the pipeline produces no output).
 *
 * @internal
 */
export async function assembleSystemPromptForSend(
  request: AssemblyRequest,
): Promise<string | undefined> {
  return (await assembleSendPrompt(request)).systemPrompt;
}
