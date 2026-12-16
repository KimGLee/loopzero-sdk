import { ConfigurationError } from "../../errors.js";
import type { AgentOptions } from "../../types/agent.js";
import type { McpServerConfig } from "../../types/mcp.js";

/**
 * Cloud tool parity validator (ADR D15 + D16).
 *
 * When `cloud:` is set on `AgentOptions`, this validator rejects
 * configurations that can't survive the trip to LoopScaleCloud. The goal: no
 * silent-drop. Either the feature serializes to JSON for PaaS (passes here)
 * or it's local-only and the caller hears about it immediately at
 * `Agent.create()` time, not at runtime.
 *
 * Coordinates with the existing checks in `validateAgentOptions`:
 *   - `programmatic_hooks_rejected` — universal (covers EC-4 hook closures).
 *   - `cloud_plugin_path_rejected` — universal cloud + plugin path.
 *   - `cloud_stdio_cwd_rejected` — cloud + stdio with cwd.
 *   - `runtime_exclusive` — local + cloud both set.
 *
 * This module adds:
 *   - `cloud_incompatible_mcp_stdio_local` — stdio command on a local FS path
 *     (`/`, `~/`, `./`, `../`). Bare commands like `npx`/`uvx`/`node`
 *     accepted (EC-3 fix: blacklist over whitelist).
 *   - `cloud_incompatible_function_resolver` — `systemPrompt` as a
 *     `SystemPromptResolver` function (must be a serializable string for
 *     cloud).
 *   - `cloud_incompatible_skills_setting`: a static skills setting other
 *     than `enabled` that changes the agent (`autoInject: false`, `inline`,
 *     `skillsDir`, `bundledDirs`, `userDir`); the payload carries only
 *     `enabled`.
 *
 * @internal
 */

export function validateCloudToolParity(options: AgentOptions): void {
  if (options.cloud === undefined) return;
  rejectFunctionSystemPrompt(options);
  rejectFunctionSkills(options);
  rejectUnsendableSkillsSettings(options);
  rejectProcessors(options);
  rejectStdioMcpLocalPaths(options);
  rejectUnsendableMcpTransports(options);
}

function rejectProcessors(options: AgentOptions): void {
  const hasProcessors =
    (options.inputProcessors?.length ?? 0) > 0 || (options.outputProcessors?.length ?? 0) > 0;
  if (hasProcessors) {
    throw new ConfigurationError(
      "Cloud agents can't run guardrail processors — a Processor carries function handlers that don't survive serialization to PaaS. Run processors on a local agent, or move the guardrail into a server-side gateway in front of LoopScaleCloud.",
      { code: "cloud_incompatible_function_resolver" },
    );
  }
}

function rejectFunctionSystemPrompt(options: AgentOptions): void {
  if (typeof options.systemPrompt === "function") {
    throw new ConfigurationError(
      "Cloud agents require systemPrompt as a serializable string. SystemPromptResolver functions can't run on PaaS — resolve to a string before Agent.create() or move the dynamic logic into a hook rule.",
      { code: "cloud_incompatible_function_resolver" },
    );
  }
}

function rejectFunctionSkills(options: AgentOptions): void {
  if (typeof options.skills === "function") {
    throw new ConfigurationError(
      "Cloud agents require skills as a static settings object. SkillsResolver functions can't run on PaaS — resolve to a SkillsSettings object before Agent.create() or move the dynamic logic into a hook rule.",
      { code: "cloud_incompatible_function_resolver" },
    );
  }
}

/**
 * The cloud payload carries `skills.enabled` and nothing else. Each other static setting either
 * names something on this machine (inline skill bodies, local skill directories) or changes prompt
 * assembly the platform does on its own, so sending the request without it would change the agent
 * without telling anyone. `skills.search` is refused by `validateOnDemandCatalogs`.
 */
function rejectUnsendableSkillsSettings(options: AgentOptions): void {
  const skills = options.skills;
  if (skills === undefined || typeof skills === "function") return;
  const unsendable: string[] = [];
  if (skills.autoInject === false) unsendable.push("autoInject: false");
  if ((skills.inline?.length ?? 0) > 0) unsendable.push("inline");
  if (skills.skillsDir !== undefined) unsendable.push("skillsDir");
  if ((skills.bundledDirs?.length ?? 0) > 0) unsendable.push("bundledDirs");
  if (skills.userDir !== undefined) unsendable.push("userDir");
  if (unsendable.length === 0) return;
  throw new ConfigurationError(
    `Cloud agents send only skills.enabled to the platform, so skills.${unsendable.join(", skills.")} would be lost. Install those skills where the cloud agent runs and name them in skills.enabled, or run the agent locally.`,
    { code: "cloud_incompatible_skills_setting" },
  );
}

function rejectStdioMcpLocalPaths(options: AgentOptions): void {
  if (options.mcpServers === undefined) return;
  for (const [name, config] of Object.entries(options.mcpServers)) {
    if (!isStdioCommandConfig(config)) continue;
    const command = (config as { command?: string }).command ?? "";
    if (isLocalPath(command)) {
      throw new ConfigurationError(
        `MCP server "${name}" uses a local-FS command path (${command}). Cloud agents can't reach local binaries — use a bare command (npx, uvx, node, …) that the PaaS VM image provides, or switch to an HTTP MCP server.`,
        { code: "cloud_incompatible_mcp_stdio_local" },
      );
    }
  }
}

/**
 * The cloud run request carries http and stdio MCP servers only. A URL server on another transport
 * (the older HTTP+SSE) would be dropped from the payload, so it is refused here, before the agent is
 * created on the service.
 */
function rejectUnsendableMcpTransports(options: AgentOptions): void {
  for (const [name, config] of Object.entries(options.mcpServers ?? {})) {
    const { type, url } = config as { type?: string; url?: unknown };
    if (typeof url !== "string" || type === undefined || type === "http") continue;
    throw new ConfigurationError(
      `MCP server "${name}" uses transport "${type}", which a cloud agent cannot send. Use type "http" (Streamable HTTP) or run the agent locally.`,
      { code: "cloud_incompatible_mcp_transport" },
    );
  }
}

function isStdioCommandConfig(config: McpServerConfig): boolean {
  const obj = config as { type?: string; command?: unknown };
  if (obj.type !== undefined && obj.type !== "stdio") return false;
  return typeof obj.command === "string" && obj.command.length > 0;
}

/**
 * Local-FS path heuristic (EC-3). Conservative: reject only patterns that
 * are unambiguously paths on the caller's disk. Bare commands (no path
 * separator at the start) are assumed to be available in the VM's PATH.
 *
 * @internal
 */
export function isLocalPath(command: string): boolean {
  return (
    command.startsWith("/") ||
    command.startsWith("~/") ||
    command.startsWith("./") ||
    command.startsWith("../")
  );
}
