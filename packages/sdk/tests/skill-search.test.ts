/**
 * Skill search (`skills.search`): with many skills the `<skills>` block stops listing them all, and
 * the send gains `skill_search` and `skill_read` over the same skills the block would have listed.
 *
 * Driven through the real per-send assembly (`assembleSendPrompt`) and the real run tool catalog
 * (`buildRunToolCatalogInput`), so what is asserted is the prompt the model gets and the tools it
 * is offered, not a copy of the wiring.
 */
import { describe, expect, it } from "vitest";

import { type InlineSkill, Skill } from "../src/create-skill.js";
import { SkillSearchTool } from "../src/define-skill-search-tool.js";
import { ConfigurationError } from "../src/errors.js";
import { buildRunToolCatalogInput } from "../src/internal/local-agent/real-local-run-tools.js";
import { searchSkills } from "../src/internal/runtime/skills/skill-search.js";
import { renderSkillsBlock } from "../src/internal/runtime/skills/skills-block.js";
import { SkillsManager } from "../src/internal/runtime/skills/skills-manager.js";
import {
  assembleSendPrompt,
  type LocalAssemblyInputs,
} from "../src/internal/runtime/system-prompt/local-assembly.js";
import { SystemPromptPipeline } from "../src/internal/runtime/system-prompt/pipeline.js";
import { validateAgentOptions } from "../src/internal/runtime/validation/validate-agent-options.js";
import type { AgentOptions, CustomTool, SkillSearchSettings } from "../src/types/agent.js";

const SKILLS: InlineSkill[] = [
  Skill.create({
    name: "deploy",
    description: "Ship the service to production",
    instructions: "Run the deploy pipeline, then watch the smoke test.",
    category: "operations",
  }),
  Skill.create({
    name: "release-notes",
    description: "Write release notes from merged pull requests",
    instructions: "Group the pull requests by area.",
  }),
  Skill.create({
    name: "invoice",
    description: "Draft a customer invoice",
    instructions: "Use the billing template.",
    category: "finance",
  }),
];

const HIDDEN: InlineSkill = {
  ...Skill.create({
    name: "wipe-database",
    description: "Delete every production table",
    instructions: "Never run this without a human.",
  }),
  disableModelInvocation: true,
};

async function assemble(search: SkillSearchSettings | undefined, skills = SKILLS) {
  const manager = new SkillsManager("/nonexistent", undefined, false, undefined, skills);
  await manager.initialize();
  const inputs: LocalAssemblyInputs = {
    agentId: "skill-search-agent",
    workspaceCwd: "/nonexistent",
    model: undefined,
    options: { skills: { inline: skills, ...(search !== undefined ? { search } : {}) } },
    context: undefined,
    skillsManager: manager,
    settingSourcesIncludeProject: false,
    systemPromptPipeline: SystemPromptPipeline.default(),
  };
  return assembleSendPrompt({
    inputs,
    userText: "hello",
    baseSystemPrompt: undefined,
    memoryFacts: [],
    activeMemorySummary: undefined,
  });
}

function tool(tools: CustomTool[], name: string): CustomTool {
  const found = tools.find((t) => t.name === name);
  if (found === undefined) throw new Error(`no ${name} among ${tools.map((t) => t.name).join()}`);
  return found;
}

describe("searchSkills ranks skills by the words of a query", () => {
  it("puts a skill whose name matches first", () => {
    const found = searchSkills(SKILLS, "release notes for pull requests");

    expect(found.map((s) => s.name)).toEqual(["release-notes"]);
  });

  it("finds a skill by its category", () => {
    expect(searchSkills(SKILLS, "finance").map((s) => s.name)).toEqual(["invoice"]);
  });

  it("returns nothing for a query with no words", () => {
    expect(searchSkills(SKILLS, " -- ")).toEqual([]);
  });

  it("caps the answer at the limit", () => {
    expect(searchSkills(SKILLS, "the", { limit: 1 })).toHaveLength(1);
  });

  it("finds a skill by a Chinese word of its description", () => {
    const billing = [{ name: "billing", description: "发票 invoice" }];

    expect(searchSkills(billing, "发票").map((s) => s.name)).toEqual(["billing"]);
  });

  it("finds a Chinese word inside an unspaced Chinese description", () => {
    const billing = [{ name: "billing", description: "开具增值税发票并发送给客户" }];

    expect(searchSkills(billing, "发票").map((s) => s.name)).toEqual(["billing"]);
  });

  it("finds a skill by a Cyrillic word whatever its case", () => {
    const billing = [{ name: "billing", description: "Выставить Счёт клиенту" }];

    expect(searchSkills(billing, "счёт").map((s) => s.name)).toEqual(["billing"]);
  });

  it("finds a skill by a Devanagari word", () => {
    const billing = [{ name: "billing", description: "ग्राहक का बिल बनाओ" }];

    expect(searchSkills(billing, "बिल").map((s) => s.name)).toEqual(["billing"]);
  });

  it("does not match a Devanagari word that differs only by a vowel sign", () => {
    const strength = [{ name: "strength", description: "बल" }];

    expect(searchSkills(strength, "बिल")).toEqual([]);
  });
});

describe("the <skills> block under skill search", () => {
  it("says how many skills are left out after the listed ones", () => {
    const block = renderSkillsBlock([{ name: "deploy", description: "Ship" }], 2);

    expect(block).toContain("  - deploy: Ship");
    expect(block).toContain("(2 more skill(s) are installed and not listed.");
  });

  it("is rendered with no listed skill when some are searchable", () => {
    expect(renderSkillsBlock([], 3)).toContain("(3 skill(s) are installed");
  });
});

describe("skills.search on a send", () => {
  it("lists every skill and adds no tool when auto mode is under its threshold", async () => {
    const { systemPrompt, skillTools } = await assemble({ threshold: 5 });

    expect(systemPrompt).toContain("- invoice: Draft a customer invoice");
    expect(skillTools).toEqual([]);
  });

  it("lists only the always-listed skills once search is active", async () => {
    const { systemPrompt } = await assemble({ mode: "always", alwaysListed: ["deploy"] });

    expect(systemPrompt).toContain("- deploy: Ship the service to production");
    expect(systemPrompt).not.toContain("invoice");
    expect(systemPrompt).toContain("(2 more skill(s) are installed and not listed.");
  });

  it("switches to search in auto mode when the skill count passes the threshold", async () => {
    const { systemPrompt, skillTools } = await assemble({ threshold: 2 });

    expect(systemPrompt).not.toContain("release-notes");
    expect(skillTools.map((t) => t.name)).toEqual(["skill_search", "skill_read"]);
  });

  it("finds an unlisted skill with skill_search", async () => {
    const { skillTools } = await assemble({ mode: "always" });

    const answer = await tool(skillTools, "skill_search").handler({ query: "customer invoice" });

    expect(answer).toContain("- invoice: Draft a customer invoice");
  });

  it("reads an unlisted skill's body with skill_read", async () => {
    const { skillTools } = await assemble({ mode: "always" });

    const body = await tool(skillTools, "skill_read").handler({ name: "deploy" });

    expect(body).toContain("Run the deploy pipeline, then watch the smoke test.");
  });

  it("never reveals a skill hidden from the model through search", async () => {
    const { skillTools } = await assemble({ mode: "always" }, [...SKILLS, HIDDEN]);

    const answer = await tool(skillTools, "skill_search").handler({ query: "delete database" });

    expect(answer).not.toContain("wipe-database");
  });

  it("rejects a resolver that answers with a malformed search setting", async () => {
    const inputs: LocalAssemblyInputs = {
      agentId: "skill-search-agent",
      workspaceCwd: "/nonexistent",
      model: undefined,
      options: { skills: () => ({ inline: SKILLS, search: { maxResults: 0 } }) },
      context: undefined,
      skillsManager: undefined,
      settingSourcesIncludeProject: false,
      systemPromptPipeline: SystemPromptPipeline.default(),
    };

    const error = await assembleSendPrompt({
      inputs,
      userText: "hello",
      baseSystemPrompt: undefined,
      memoryFacts: [],
      activeMemorySummary: undefined,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigurationError);
    expect((error as ConfigurationError).code).toBe("skill_search_invalid");
    expect((error as ConfigurationError).message).toContain(
      "maxResults must be a positive integer",
    );
  });
});

describe("skill tools in the run's tool catalog", () => {
  const catalog = (callerTools: CustomTool[], skillTools: CustomTool[]) =>
    buildRunToolCatalogInput({
      agentOptions: { tools: callerTools },
      sendOptions: undefined,
      pluginManager: undefined,
      subagents: undefined,
      effectiveModel: undefined,
      skillTools,
    }).customTools?.map((t) => t.name);

  it("appends skill_search and skill_read after the caller's tools", () => {
    const search = SkillSearchTool.create(SKILLS);
    const read = { ...search, name: "skill_read" };

    expect(catalog([], [search, read])).toEqual(["skill_search", "skill_read"]);
  });

  it("keeps the caller's own skill_read instead of adding a second one", () => {
    const search = SkillSearchTool.create(SKILLS);
    const own: CustomTool = { ...search, name: "skill_read", description: "mine" };

    expect(catalog([own], [search, { ...search, name: "skill_read" }])).toEqual([
      "skill_read",
      "skill_search",
    ]);
  });
});

describe("SkillSearchTool", () => {
  it("finds a skill by a query written in Chinese", async () => {
    const billing = [
      Skill.create({ name: "billing", description: "发票 invoice", instructions: "x" }),
    ];

    const answer = await SkillSearchTool.create(billing).handler({ query: "发票" });

    expect(answer).toContain("billing");
    expect(answer).not.toContain("No skill matches");
  });

  it("answers a query that matches nothing with a sentence, not an error", async () => {
    const answer = await SkillSearchTool.create(SKILLS).handler({ query: "astronomy" });

    expect(answer).toBe('No skill matches "astronomy" among 3 installed. Try other words.');
  });

  it("re-reads a function source on every call", async () => {
    const live: InlineSkill[] = [];
    const search = SkillSearchTool.create(() => live);
    live.push(...SKILLS);

    expect(await search.handler({ query: "invoice" })).toContain("- invoice:");
  });

  it("refuses a maxResults that is not a positive integer", () => {
    expect(() => SkillSearchTool.create(SKILLS, { maxResults: 1.5 })).toThrow(
      expect.objectContaining({ code: "skill_search_invalid" }),
    );
  });
});

describe("Agent.create validates the on-demand catalog options", () => {
  const local = (extra: Partial<AgentOptions>): AgentOptions => ({
    model: { id: "openai/gpt-4o-mini" },
    local: { cwd: "/nonexistent" },
    ...extra,
  });

  it("rejects a toolSearch threshold that is negative", () => {
    expect(() => validateAgentOptions(local({ toolSearch: { threshold: -1 } }))).toThrow(
      expect.objectContaining({
        code: "tool_search_invalid",
        message: "toolSearch: threshold must be a non-negative integer, got -1",
      }),
    );
  });

  it("rejects an unknown skills.search mode", () => {
    const skills = { search: { mode: "sometimes" } } as unknown as AgentOptions["skills"];

    expect(() => validateAgentOptions(local({ skills }))).toThrow(
      expect.objectContaining({ code: "skill_search_invalid" }),
    );
  });

  it("refuses toolSearch on a cloud agent instead of sending every tool", () => {
    const cloud: AgentOptions = {
      model: { id: "openai/gpt-4o-mini" },
      cloud: { repos: [{ url: "https://github.com/example/repo" }] },
      toolSearch: { mode: "always" },
    } as AgentOptions;

    expect(() => validateAgentOptions(cloud)).toThrow(
      expect.objectContaining({ code: "cloud_on_demand_catalog_rejected" }),
    );
  });
});
