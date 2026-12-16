/**
 * MCP servers declared in files: `.loopzero/mcp.json` of the project and of the user.
 *
 * @internal
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { ConfigurationError } from "../../errors.js";
import type { McpServerConfig } from "../../types/mcp.js";
import { getLoopZeroHome, loopzeroConfigRoot } from "../persistence/paths.js";

/**
 * The servers of the `mcp.json` files `local.settingSources` names. A project server wins over a user
 * server of the same name. An absent file declares nothing; a broken one fails the send.
 */
export async function readMcpServersFromFiles(
  cwd: string,
  sources: { readonly project: boolean; readonly user: boolean },
): Promise<Record<string, McpServerConfig>> {
  return {
    ...(sources.user ? await readServers(join(getLoopZeroHome(homedir()), "mcp.json")) : {}),
    ...(sources.project ? await readServers(join(loopzeroConfigRoot(cwd), "mcp.json")) : {}),
  };
}

async function readServers(path: string): Promise<Record<string, McpServerConfig>> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new ConfigurationError(`Cannot read ${path}: ${errorText(cause)}`, {
      code: "mcp_config_unreadable",
      cause,
    });
  }
  return parseServers(path, raw);
}

function parseServers(path: string, raw: string): Record<string, McpServerConfig> {
  const invalid = (reason: string, cause?: unknown): ConfigurationError =>
    new ConfigurationError(`Invalid ${path}: ${reason}`, {
      code: "mcp_config_invalid",
      ...(cause !== undefined ? { cause } : {}),
    });
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw invalid(errorText(cause), cause);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw invalid("the top level must be an object");
  }
  const servers = (parsed as { servers?: unknown }).servers;
  if (servers === undefined) return {};
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) {
    throw invalid('"servers" must be an object');
  }
  for (const [name, server] of Object.entries(servers)) {
    if (!startsOrReachesAServer(server)) {
      throw invalid(`server "${name}" needs a "command" or a "url"`);
    }
  }
  return servers as Record<string, McpServerConfig>;
}

function startsOrReachesAServer(server: unknown): boolean {
  if (typeof server !== "object" || server === null) return false;
  const { command, url } = server as { command?: unknown; url?: unknown };
  return typeof command === "string" || typeof url === "string";
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
