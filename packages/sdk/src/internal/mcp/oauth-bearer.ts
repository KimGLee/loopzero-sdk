/**
 * Resolves the `Authorization` value an HTTP MCP server's `auth.oauth` declares.
 *
 * Stored token still valid -> used. Expired with a refresh token -> refreshed (one refresh in
 * flight per server). Otherwise the PKCE flow runs and its result is stored.
 *
 * Internal module, not part of the public API.
 */

import { ConfigurationError } from "../../errors.js";
import type { McpAuthConfig, McpOAuthConfig } from "../../types/mcp.js";
import { refreshAccessToken, runPkceFlow } from "./oauth.js";
import { discoverOAuth } from "./oauth-discovery.js";
import { getTokens, lockedRefresh, type OAuthTokens, setTokens } from "./token-storage.js";

/** Slack so a token is not sent in the last moments of its life. */
const EXPIRY_SKEW_MS = 30_000;

async function obtain(
  serverName: string,
  clientId: string,
  scopes: string[] | undefined,
  oauth: McpOAuthConfig,
): Promise<OAuthTokens> {
  const stored = await getTokens(serverName);
  if (stored?.accessToken !== undefined && stored.expiresAt - EXPIRY_SKEW_MS > Date.now()) {
    return stored;
  }
  const refreshToken = stored?.refreshToken;
  if (refreshToken !== undefined) {
    try {
      return await lockedRefresh(serverName, () =>
        refreshAccessToken(serverName, clientId, refreshToken, oauth),
      );
    } catch {
      // Refresh refused (revoked, expired): fall through to a fresh authorization.
    }
  }
  const fresh = await runPkceFlow(serverName, clientId, scopes, oauth);
  await setTokens(serverName, fresh);
  return fresh;
}

/** Discovered endpoints per server URL and client id, so discovery runs once per process for each. */
const discovered = new Map<string, Promise<McpOAuthConfig>>();

/** `oauth` with its endpoints, discovered from `serverUrl` when the config leaves them out. */
async function withEndpoints(
  oauth: McpOAuthConfig,
  clientId: string,
  serverUrl: string | undefined,
): Promise<McpOAuthConfig> {
  if (oauth.authorizationEndpoint !== undefined && oauth.tokenEndpoint !== undefined) return oauth;
  if (serverUrl === undefined) return oauth;
  const key = `${serverUrl} ${clientId}`;
  let pending = discovered.get(key);
  if (pending === undefined) {
    pending = discoverOAuth(serverUrl).then((found) => {
      if (clientId.startsWith("https://") && !found.clientMetadataSupported) {
        throw new ConfigurationError(
          `MCP OAuth: CLIENT_ID ${clientId} is a client metadata URL, and the authorization server for ${serverUrl} does not advertise client_id_metadata_document_supported`,
          { code: "oauth_client_metadata_unsupported" },
        );
      }
      return {
        ...oauth,
        authorizationEndpoint: found.authorizationEndpoint,
        tokenEndpoint: found.tokenEndpoint,
        resource: oauth.resource ?? found.resource,
      };
    });
    discovered.set(key, pending);
    // A failed discovery is not cached: the next request tries again.
    pending.catch(() => discovered.delete(key));
  }
  return await pending;
}

/**
 * `Bearer <token>` for the server, obtained through the declared OAuth flow. Endpoints the config
 * leaves out are discovered from `serverUrl`.
 */
export async function resolveBearer(
  serverName: string,
  auth: McpAuthConfig,
  serverUrl?: string,
): Promise<string> {
  if (auth.oauth === undefined)
    throw new Error(`MCP server "${serverName}" declares no auth.oauth`);
  const oauth = await withEndpoints(auth.oauth, auth.CLIENT_ID, serverUrl);
  const tokens = await obtain(serverName, auth.CLIENT_ID, auth.scopes, oauth);
  return `Bearer ${tokens.accessToken}`;
}
