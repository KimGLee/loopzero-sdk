import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Agent } from "../src/agent.js";
import { startScriptedModelServer } from "../src/testing/index.js";
import type { AgentOptions, SkillsSettings } from "../src/types/agent.js";
import { createTempWorkspace, type TempWorkspace } from "./helpers/temp-workspace.js";

/*
 * `SkillsSettings.enabled` promises that a skill it leaves out cannot be listed or read. A custom
 * `systemPrompt` function formats its own skill list from `ctx.skills`, so that list has to come
 * from the same per-send resolution the `<skills>` block uses, whether `skills` is a static object
 * or a resolver function.
 */

let workspace: TempWorkspace;

beforeEach(async () => {
  workspace = await createTempWorkspace();
  for (const name of ["pdf-report", "release"]) {
    await workspace.writeText(
      `.loopzero/skills/${name}/SKILL.md`,
      `---\nname: ${name}\ndescription: Test\n---\nBody`,
    );
  }
});

afterEach(async () => {
  await workspace.cleanup();
});

async function skillsSeenBySystemPrompt(skills: AgentOptions["skills"]): Promise<string[]> {
  const server = await startScriptedModelServer({ steps: [{ text: "ok" }] });
  let seen: string[] = [];
  const agent = await Agent.create({
    apiKey: "local",
    model: server.model,
    local: { cwd: workspace.cwd, settingSources: ["project"] },
    skills,
    systemPrompt: (ctx) => {
      seen = ctx.skills.map((skill) => skill.name);
      return "custom";
    },
  });
  try {
    await (await agent.send("hi")).wait();
  } finally {
    await agent.dispose();
    await server.close();
  }
  return seen;
}

const ONLY_PDF: SkillsSettings = { enabled: ["pdf-report"], autoInject: false };

describe("a custom systemPrompt's ctx.skills", () => {
  it("holds only the skills a static setting enables", async () => {
    expect(await skillsSeenBySystemPrompt(ONLY_PDF)).toEqual(["pdf-report"]);
  });

  it("holds only the skills a per-send resolver enables", async () => {
    expect(await skillsSeenBySystemPrompt(() => ONLY_PDF)).toEqual(["pdf-report"]);
  });

  it("comes from the same single resolver call the <skills> block uses", async () => {
    let calls = 0;

    await skillsSeenBySystemPrompt(() => {
      calls += 1;
      return ONLY_PDF;
    });

    expect(calls).toBe(1);
  });
});
