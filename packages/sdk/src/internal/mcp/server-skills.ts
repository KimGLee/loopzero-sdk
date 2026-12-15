/**
 * The client side of the Skills extension of MCP (`io.modelcontextprotocol/skills`): the skills a
 * server publishes, as the inline skills an agent takes. The official client checks each file
 * against the digest the server listed for it.
 *
 * @internal
 */
import { type Client, ProtocolError, SdkError, SdkErrorCode } from "@modelcontextprotocol/client";
import {
  type Skill as ServerSkill,
  SkillsClient,
  SkillVerificationError,
} from "@modelcontextprotocol/client/ext/skills";
import type { InlineSkill } from "../../create-skill.js";
import { ConfigurationError } from "../../errors.js";
import { diag } from "../diagnostics.js";
import {
  parseSkillFrontmatter,
  stripSkillFrontmatter,
} from "../runtime/skills/skill-frontmatter.js";

export interface ReadServerSkillsOptions {
  /** Only the skills of these names are read. Absent: all of them. */
  readonly names?: readonly string[];
  readonly timeout?: number;
}

/** The text documents under the skill's `references/`, by file name, as a skill on disk has them. */
async function referencesOf(
  skills: SkillsClient,
  skill: ServerSkill,
  timeout: number | undefined,
): Promise<Record<string, string>> {
  const root = new URL("references/", skill.uri).href;
  const files = Array.isArray(skill.resources) ? skill.resources : [];
  const references: Record<string, string> = {};
  for (const { uri } of files) {
    if (!uri.startsWith(root)) continue;
    const name = decodeURIComponent(uri.slice(root.length));
    const { text } = await skills.read(skill, uri, { timeout });
    if (text !== undefined && !name.includes("/")) references[name] = text;
  }
  return references;
}

async function inlineSkill(
  skills: SkillsClient,
  serverName: string,
  skill: ServerSkill,
  timeout: number | undefined,
): Promise<InlineSkill> {
  const { text = "" } = await skills.read(skill, undefined, { timeout });
  const references = await referencesOf(skills, skill, timeout);
  return {
    ...parseSkillFrontmatter(text, skill.frontmatter.name),
    // Where it came from, for whoever lists the agent's skills.
    source: `mcp://${encodeURIComponent(serverName)}/${skill.uri.replace(/^skill:\/\//, "")}`,
    instructions: stripSkillFrontmatter(text),
    ...(Object.keys(references).length === 0 ? {} : { references }),
  };
}

/** True when the next skill may still be fine, so not for a lost connection. */
function isProblemOfSkill(error: unknown): error is Error {
  return (
    error instanceof SkillVerificationError ||
    error instanceof ConfigurationError ||
    error instanceof ProtocolError ||
    (error instanceof SdkError && error.code === SdkErrorCode.InvalidResult)
  );
}

/**
 * The skills `client`'s server publishes; none when it lacks the extension. A skill that cannot be
 * trusted or parsed is left out and reported, as an invalid one on disk is.
 */
export async function readServerSkills(
  client: Client,
  serverName: string,
  { names, timeout }: ReadServerSkillsOptions,
): Promise<InlineSkill[]> {
  const skills = new SkillsClient(client, { skipInvalid: true });
  const left = (what: string, why: string): void =>
    diag(`[loopzero-sdk] MCP ${serverName} skill ${what} skipped: ${why}\n`);
  const listing = await skills.list(undefined, { timeout });
  for (const { uri, index, reason } of listing.invalid) left(uri ?? `#${index}`, reason);
  const wanted = listing.skills.filter(
    ({ frontmatter }) => names === undefined || names.includes(frontmatter.name),
  );
  const read: InlineSkill[] = [];
  for (const skill of wanted) {
    try {
      read.push(await inlineSkill(skills, serverName, skill, timeout));
    } catch (error) {
      if (!isProblemOfSkill(error)) throw error;
      left(skill.frontmatter.name, error.message);
    }
  }
  return read;
}
