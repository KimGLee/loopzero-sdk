/**
 * OAuth endpoint discovery for an MCP server, as the MCP authorization spec lays it out:
 *
 * 1. An unauthenticated request gets a 401 whose `WWW-Authenticate` names the protected resource
 *    metadata (RFC 9728). Without that header, the well-known paths on the server's origin are
 *    tried, path-suffixed first.
 * 2. The resource metadata names the authorization server; its metadata (RFC 8414, or OpenID
 *    Connect discovery) gives the authorization and token endpoints.
 *
 * Internal module, not part of the public API.
 */

import { ConfigurationError } from "../../errors.js";

/** What discovery found for one MCP server. */
export interface DiscoveredOAuth {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  /** The resource indicator (RFC 8707) to send with the authorization and token requests. */
  resource: string;
  /** The authorization server accepts an HTTPS URL as `client_id` (Client ID Metadata Document). */
  clientMetadataSupported: boolean;
}

interface ResourceMetadata {
  resource?: unknown;
  authorization_servers?: unknown;
}

interface ServerMetadata {
  authorization_endpoint?: unknown;
  token_endpoint?: unknown;
  client_id_metadata_document_supported?: unknown;
}

function failed(message: string): ConfigurationError {
  return new ConfigurationError(`MCP OAuth discovery: ${message}`, {
    code: "oauth_discovery_failed",
  });
}

/** The `resource_metadata` URL a `WWW-Authenticate: Bearer ...` header names, if any. */
export function resourceMetadataFromChallenge(header: string | null): string | undefined {
  if (header === null) return undefined;
  const match = /resource_metadata="([^"]+)"/i.exec(header);
  return match?.[1];
}

/** `/.well-known/<name>` on `url`'s origin, with the URL's path appended, then without it. */
function wellKnownCandidates(url: URL, name: string): string[] {
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "");
  const suffixed = `${url.origin}/.well-known/${name}${path}`;
  const bare = `${url.origin}/.well-known/${name}`;
  return path === "" ? [bare] : [suffixed, bare];
}

async function firstJson<T>(candidates: string[], what: string): Promise<T> {
  const tried: string[] = [];
  for (const candidate of candidates) {
    const response = await fetch(candidate, { headers: { accept: "application/json" } });
    if (response.ok) return (await response.json()) as T;
    tried.push(`${candidate} (HTTP ${response.status})`);
  }
  throw failed(`no ${what} found; tried ${tried.join(", ")}`);
}

/** The challenge an unauthenticated request to the server answers with. */
async function probe(serverUrl: string): Promise<string | undefined> {
  const response = await fetch(serverUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "ping" }),
  });
  await response.body?.cancel();
  return response.status === 401
    ? resourceMetadataFromChallenge(response.headers.get("www-authenticate"))
    : undefined;
}

function serverMetadataCandidates(issuer: URL): string[] {
  const path = issuer.pathname === "/" ? "" : issuer.pathname.replace(/\/$/, "");
  const candidates = [
    `${issuer.origin}/.well-known/oauth-authorization-server${path}`,
    `${issuer.origin}/.well-known/openid-configuration${path}`,
  ];
  if (path !== "") candidates.push(`${issuer.origin}${path}/.well-known/openid-configuration`);
  return candidates;
}

function requireString(value: unknown, field: string, source: string): string {
  if (typeof value !== "string" || value === "") throw failed(`${source} has no ${field}`);
  return value;
}

/** Discover the OAuth endpoints that protect `serverUrl`. */
export async function discoverOAuth(serverUrl: string): Promise<DiscoveredOAuth> {
  const url = new URL(serverUrl);
  const challenged = await probe(serverUrl);
  const resourceCandidates =
    challenged === undefined ? wellKnownCandidates(url, "oauth-protected-resource") : [challenged];
  const resourceMeta = await firstJson<ResourceMetadata>(
    resourceCandidates,
    "protected resource metadata (oauth-protected-resource)",
  );
  const servers = resourceMeta.authorization_servers;
  const issuer = Array.isArray(servers) ? servers[0] : undefined;
  const issuerUrl = requireString(issuer, "authorization_servers entry", "resource metadata");
  const serverMeta = await firstJson<ServerMetadata>(
    serverMetadataCandidates(new URL(issuerUrl)),
    `authorization server metadata for ${issuerUrl}`,
  );
  const source = `authorization server metadata for ${issuerUrl}`;
  return {
    authorizationEndpoint: requireString(
      serverMeta.authorization_endpoint,
      "authorization_endpoint",
      source,
    ),
    tokenEndpoint: requireString(serverMeta.token_endpoint, "token_endpoint", source),
    resource: typeof resourceMeta.resource === "string" ? resourceMeta.resource : serverUrl,
    clientMetadataSupported: serverMeta.client_id_metadata_document_supported === true,
  };
}
