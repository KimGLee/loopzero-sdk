import packageJson from "../../../package.json" with { type: "json" };
import { NetworkError } from "../../errors.js";
import type { McpImplementationInfo } from "../../types/mcp.js";
import { supportsElicitation } from "./elicitation.js";

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export type McpProtocolVersion = (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number];

function isSupportedVersion(value: unknown): value is McpProtocolVersion {
  return (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly unknown[]).includes(value);
}

const DEFAULT_CLIENT_INFO: McpImplementationInfo = {
  name: "loopzero-sdk",
  version: packageJson.version,
};

/** The `serverInfo` of an `initialize` answer, or undefined when it has no name and version. @internal */
export function serverInfoOf(response: unknown): McpImplementationInfo | undefined {
  const info = (response as { result?: { serverInfo?: unknown } } | undefined)?.result?.serverInfo;
  if (typeof info !== "object" || info === null) return undefined;
  const { name, version, title } = info as Record<string, unknown>;
  if (typeof name !== "string" || typeof version !== "string") return undefined;
  return typeof title === "string" ? { name, version, title } : { name, version };
}

type RpcRequester = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** What `initialize` offers: the revision, the elicitation capability and who the client is. @internal */
export interface InitializeOffer {
  readonly offered: McpProtocolVersion;
  /** Declare elicitation (only when the revision has it). Defaults to `false`. */
  readonly elicitation?: boolean;
  /** Defaults to {@link DEFAULT_CLIENT_INFO}. */
  readonly clientInfo?: McpImplementationInfo | undefined;
}

/** Sends `initialize`, checks the answered revision and returns it. @internal */
export async function rpcInitialize(
  request: RpcRequester,
  name: string,
  { offered, elicitation = false, clientInfo = DEFAULT_CLIENT_INFO }: InitializeOffer,
): Promise<McpProtocolVersion | undefined> {
  const response = await request("initialize", {
    protocolVersion: offered,
    // Declared only with a handler and a revision that has it, so no server waits on a mute client.
    capabilities: {
      tools: {},
      ...(elicitation && supportsElicitation(offered) ? { elicitation: {} } : {}),
    },
    clientInfo,
  });
  const answered = (response as { result?: { protocolVersion?: unknown } } | undefined)?.result
    ?.protocolVersion;
  // A reply with no version at all (a minimal or legacy server) is tolerated: nothing is negotiated
  // and no header is sent. Only an explicit answer outside the supported list is refused.
  if (answered === undefined) return undefined;
  if (!isSupportedVersion(answered)) {
    throw new NetworkError(
      `MCP ${name} answered protocol version ${String(answered)}, which this client does not support (offered ${offered})`,
      { code: "mcp_protocol_unsupported" },
    );
  }
  return answered;
}
