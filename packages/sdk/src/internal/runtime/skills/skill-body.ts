import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { stripSkillFrontmatter } from "./skill-frontmatter.js";

/**
 * `${CLAUDE_SKILL_DIR}` — the skill's own directory, and the reason skills are directories.
 *
 * A skill ships scripts and reference documents beside its `SKILL.md`, and the body has to point at
 * them. Without this there is no expressible path: the skill does not know where it was installed,
 * and neither does its author at the time of writing.
 *
 * Substituted ONLY for a skill read from disk. An inline skill has no directory — nothing was
 * installed anywhere — so the text is left exactly as written. That is an honest limit rather than a
 * guess: leaving it says "this does not apply here", while inventing a path would hand the model a
 * command that fails somewhere plausible.
 */
// biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is literal text a skill body contains, not an unescaped template literal
const SKILL_DIR_PLACEHOLDER = "${CLAUDE_SKILL_DIR}";

/** Read `<skillDir>/references/*` into the same `filename → content` map inline skills carry. */
async function readReferences(skillDir: string): Promise<Record<string, string> | undefined> {
  const dir = join(skillDir, "references");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return undefined;
  }
  const refs: Record<string, string> = {};
  for (const name of names) {
    try {
      refs[name] = await readFile(join(dir, name), "utf8");
    } catch {
      // A subdirectory, a dangling symlink, a file that vanished between the listing and the read.
      // Skipping one document is right; failing the whole read would make a skill unreadable
      // because something beside it was.
    }
  }
  return Object.keys(refs).length > 0 ? refs : undefined;
}

/**
 * The body and references of a skill read from disk, as `skill_read` and `agent.skills.get()` both
 * return them: `${CLAUDE_SKILL_DIR}` replaced with the skill's folder and `references/` read in.
 *
 * @internal
 */
export async function readDiskSkillBody(
  source: string,
): Promise<{ instructions: string; references?: Record<string, string> }> {
  const skillDir = dirname(source);
  const body = stripSkillFrontmatter(await readFile(source, "utf8"));
  const instructions = body.replaceAll(SKILL_DIR_PLACEHOLDER, skillDir);
  const references = await readReferences(skillDir);
  return references === undefined ? { instructions } : { instructions, references };
}
