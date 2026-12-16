/**
 * The MCP client of the SDK: the official `@modelcontextprotocol/client` behind this SDK's config,
 * errors and lifecycle.
 *
 * The official client speaks the protocol: revision 2026-07-28, where a connection has no handshake
 * and each request says who sends it, and the 2025 ones, which open with `initialize`. What stays
 * here is what the agent loop relies on and the protocol does not say: typed errors, a server
 * process that comes back after it drops, one deadline per request, and the notification listeners.
 *
 * @internal
 */

import type {
  McpHttpServerConfig,
  McpServerConfig,
  McpStdioServerConfig,
} from "../../types/mcp.js";
import type { McpClient } from "./base-client.js";
import type { McpClientHooks } from "./elicitation.js";
import { HttpMcpClient } from "./http-client.js";
import { type McpProtocolVersion, SUPPORTED_MCP_PROTOCOL_VERSIONS } from "./protocol-version.js";
import type { McpTool, McpToolCallResult } from "./rpc-helpers.js";
import { SseMcpClient } from "./sse-client.js";
import { StdioMcpClient } from "./stdio-client.js";
import { withToolFilter } from "./tool-filter.js";

export type { McpClient, McpProtocolVersion, McpTool, McpToolCallResult };
export { SUPPORTED_MCP_PROTOCOL_VERSIONS };

export function createMcpClient(
  name: string,
  config: McpServerConfig,
  fetchImpl: typeof fetch = fetch,
  hooks: McpClientHooks = {},
): McpClient {
  const client = isStdio(config)
    ? new StdioMcpClient(name, config, hooks)
    : remoteClient(name, config as McpHttpServerConfig, fetchImpl, hooks);
  return withToolFilter(client, name, config.tools);
}

function remoteClient(
  name: string,
  config: McpHttpServerConfig,
  fetchImpl: typeof fetch,
  hooks: McpClientHooks,
): McpClient {
  const Client = config.type === "sse" ? SseMcpClient : HttpMcpClient;
  return new Client(name, config, fetchImpl, hooks);
}

function isStdio(config: McpServerConfig): config is McpStdioServerConfig {
  if ((config as { type?: string }).type === "stdio") return true;
  return "command" in config && typeof (config as { command?: unknown }).command === "string";
}
