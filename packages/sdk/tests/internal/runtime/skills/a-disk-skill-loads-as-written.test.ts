import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { bootstrapSubmanagers } from "../../../../src/internal/local-agent/local-agent-bootstrap.js";
import { discoverSkills, type InvalidSkillInfo } from "../../../../src/skills.js";
import { removeTempDirRobustSync } from "../../../helpers/temp-workspace.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) removeTempDirRobustSync(d);
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function writeSkill(dir: string, frontmatter: string, body = "Body."): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\n${frontmatter}\n---\n${body}\n`);
}

async function agentSkills(cwd: string, skills: Record<string, unknown>) {
  const sub = bootstrapSubmanagers({
    options: { skills },
    workspaceCwd: cwd,
    settingSourcesIncludeProject: true,
    settingSourcesIncludePlugins: false,
  } as unknown as Parameters<typeof bootstrapSubmanagers>[0]);
  await sub.skillsManager?.initialize();
  return sub.skills;
}

describe("a skill on disk loads as its files say", () => {
  it("agent.skills.get() replaces CLAUDE_SKILL_DIR and returns references, as skill_read does", async () => {
    const ws = tempDir("skill-get-");
    const skillDir = join(ws, ".loopzero", "skills", "release");
    writeSkill(
      skillDir,
      "name: release\ndescription: Cut a release.",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder a skill body contains
      "Follow ${CLAUDE_SKILL_DIR}/references/checklist.md",
    );
    mkdirSync(join(skillDir, "references"));
    writeFileSync(join(skillDir, "references", "checklist.md"), "- tests green\n");

    const got = await (await agentSkills(ws, {}))?.get("release");

    expect(got?.instructions).toBe(`Follow ${skillDir}/references/checklist.md`);
    expect(got?.references).toEqual({ "checklist.md": "- tests green\n" });
  });

  it("reads requires-bins written as a YAML block list", async () => {
    const root = tempDir("skill-bins-");
    writeSkill(
      join(root, "multi"),
      "name: multi\ndescription: Multi-line list.\nrequires-bins:\n  - definitely-not-installed",
    );

    const [skill] = await discoverSkills(root);

    expect(skill?.requiresBins).toEqual(["definitely-not-installed"]);
  });

  it("reports requires-bins that is not a list of names", async () => {
    const root = tempDir("skill-bins-");
    writeSkill(join(root, "odd"), "name: odd\ndescription: A number.\nrequires-bins: 42");
    const invalid: InvalidSkillInfo[] = [];

    const skills = await discoverSkills(root, { onInvalidSkill: (i) => invalid.push(i) });

    expect(skills).toEqual([]);
    expect(invalid.map((i) => i.code)).toEqual(["schema_invalid"]);
  });

  it("resolves a relative skillsDir against the agent's cwd, not the process folder", async () => {
    const ws = tempDir("skill-dir-");
    writeSkill(join(ws, "my-skills", "m1"), "description: m1");
    expect(process.cwd()).not.toBe(ws);

    const listed = await (await agentSkills(ws, { skillsDir: "./my-skills" }))?.list();

    expect(listed?.map((s) => s.source)).toEqual([join(ws, "my-skills", "m1", "SKILL.md")]);
  });

  it("loads a symlinked skill folder that stays inside the skills folder, and skips one that escapes", async () => {
    const root = tempDir("skill-link-");
    const outside = tempDir("skill-outside-");
    writeSkill(join(root, "inner-target"), "name: inner\ndescription: Linked from inside.");
    writeSkill(join(outside, "far"), "name: far\ndescription: Outside.");
    symlinkSync("inner-target", join(root, "inner-link"));
    symlinkSync(join(outside, "far"), join(root, "far-link"));

    const sources = (await discoverSkills(root)).map((s) => s.source).sort();

    expect(sources).toEqual([
      join(root, "inner-link", "SKILL.md"),
      join(root, "inner-target", "SKILL.md"),
    ]);
  });
});
