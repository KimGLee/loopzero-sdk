import type { ClientOptions } from "@modelcontextprotocol/client";
import packageJson from "../../../package.json" with { type: "json" };
import type { McpImplementationInfo } from "../../types/mcp.js";
import { HANDSHAKE_FLOOR_MS } from "./handshake-timeout.js";

/** Newest first. `2026-07-28` has no handshake; the others open with `initialize`. */
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  "2026-07-28",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;
export type McpProtocolVersion = (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number];

export const MODERN: McpProtocolVersion = "2026-07-28";

export function isSupportedVersion(value: unknown): value is McpProtocolVersion {
  return (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly unknown[]).includes(value);
}

export const DEFAULT_CLIENT_INFO: McpImplementationInfo = {
  name: "loopzero-sdk",
  version: packageJson.version,
};

/**
 * Which revisions the client offers, and how it finds the server's.
 *
 * Without a pin it asks with `server/discover` and goes on with `initialize` when the answer is not
 * one of 2026. `legacyOnly` skips the question, for a server already known not to understand it.
 */
export function negotiationFor(
  pinned: McpProtocolVersion | undefined,
  timeoutMs: number,
  legacyOnly: boolean,
): Pick<ClientOptions, "supportedProtocolVersions" | "versionNegotiation"> {
  if (pinned === MODERN) {
    return { supportedProtocolVersions: [MODERN], versionNegotiation: { mode: { pin: MODERN } } };
  }
  const rest = SUPPORTED_MCP_PROTOCOL_VERSIONS.filter((version) => version !== pinned);
  if (pinned !== undefined || legacyOnly) {
    const legacy = rest.filter((version) => version !== MODERN);
    return {
      supportedProtocolVersions: pinned === undefined ? legacy : [pinned, ...legacy],
      versionNegotiation: { mode: "legacy" },
    };
  }
  return {
    supportedProtocolVersions: rest,
    versionNegotiation: {
      mode: "auto",
      // A stdio server of 2025 may ignore the question, and then this is how long it costs.
      probe: { timeoutMs: Math.min(timeoutMs, HANDSHAKE_FLOOR_MS) },
    },
  };
}
