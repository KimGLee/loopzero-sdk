/**
 * Owner: `internal/mcp/` (2 of 5 importers). Derived from the import graph, not declared —
 * `tests/lint/types-name-their-owner.test.ts` re-derives it.
 *
 */
import type { EnvPolicy } from "./env-policy.js";

/**
 * The `clientInfo` or `serverInfo` one side of an MCP connection names itself with in
 * `initialize`.
 *
 * @public
 */
export interface McpImplementationInfo {
  readonly name: string;
  readonly version: string;
  /** A display name, from protocol revision 2025-06-18. */
  readonly title?: string;
}

/**
 * MCP server configuration accepted by `Agent.create()` and `agent.send()`.
 *
 * @public
 */
export type McpStdioServerConfig = {
  type?: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /** Local agents only. Cloud rejects this field. */
  cwd?: string;
  /**
   * #59 — per-request timeout in ms. A request that gets no reply within this
   * window rejects with a typed `NetworkError` (`code: "mcp_timeout"`) instead
   * of hanging the agent loop forever. Default 30_000.
   */
  requestTimeoutMs?: number;
  /**
   * Pin the MCP protocol revision, for a server that misbehaves on the newest. Default: the client
   * asks the server, uses `"2026-07-28"` when it speaks it and opens with `initialize` otherwise,
   * offering `"2025-06-18"`. With `"2026-07-28"` pinned there is no fallback. With an older pin the
   * server may still answer another older supported revision. A server that shares no revision with
   * the client rejects `initialize` with `NetworkError` code `mcp_protocol_unsupported`.
   */
  protocolVersion?: "2026-07-28" | "2025-06-18" | "2025-03-26" | "2024-11-05";
  /**
   * The name and version this client gives the server in `initialize`, for a product that wants
   * servers to see its own name. Default `{ name: "loopzero-sdk", version: <the SDK version> }`.
   */
  clientInfo?: McpImplementationInfo;
  /**
   * #54 — env inherit/scrub policy for the spawned MCP server process. Defaults
   * to `"inherit-scrubbed"` (drop secret-like host vars: `*KEY*`/`*SECRET*`/
   * `*TOKEN*`/`*PASSWORD*`/`*_AUTH*`/…) so a third-party MCP server binary cannot
   * exfiltrate host secrets via the environment. `env` above is merged AFTER the
   * policy and always wins. Pass `"all"` to restore full inheritance.
   */
  envPolicy?: EnvPolicy;
  /**
   * Run the calls a model makes to this server's tools in ONE step one at a time, in the order the
   * model listed them, instead of at once. Set it for a stateful server whose tools act on shared
   * state, such as a browser MCP server where a snapshot must wait for the navigation before it.
   * Calls to other servers or non-MCP tools in the same step are not held behind it. Default `false`.
   */
  sequential?: boolean;
  /**
   * Filter the tools this server offers, by the server's own tool names. `include` keeps only the
   * listed names; `exclude` drops names and is applied after `include`. A call to a filtered-out
   * name is refused before any request reaches the server.
   */
  tools?: {
    /** Only these tool names (as the server lists them) are offered. */
    include?: string[];
    /** These names are never offered. Applied after include. */
    exclude?: string[];
  };
};

/**
 * OAuth-style auth bundle for HTTP/SSE MCP servers.
 *
 * @public
 */
export interface McpAuthConfig {
  /**
   * The OAuth client id. An `https://` URL is a Client ID Metadata Document: the authorization
   * server fetches the client's description from it, so no registration is needed. Discovery
   * refuses such an id when the server does not advertise `client_id_metadata_document_supported`.
   */
  CLIENT_ID: string;
  CLIENT_SECRET?: string;
  scopes?: string[];
  /**
   * OAuth 2.1 PKCE flow configuration (ADR D41, v1.2+). When present, the
   * SDK runs the PKCE flow on first use and stores tokens via keychain or
   * file. Without this, the SDK relies on `CLIENT_SECRET` + manual headers.
   */
  oauth?: McpOAuthConfig;
}

/**
 * OAuth 2.1 PKCE flow descriptor. See ADR D41.
 *
 * @public
 */
export interface McpOAuthConfig {
  /**
   * Authorization endpoint (e.g. https://api.notion.com/v1/oauth/authorize). Omit it, with
   * `tokenEndpoint`, to discover both from the server: the 401's `WWW-Authenticate` names the
   * protected resource metadata (RFC 9728), which names the authorization server (RFC 8414).
   */
  authorizationEndpoint?: string;
  /** Token endpoint (e.g. https://api.notion.com/v1/oauth/token). Discovered when omitted. */
  tokenEndpoint?: string;
  /**
   * Resource indicator (RFC 8707) sent with the authorization and token requests. Discovery sets
   * it from the resource metadata; set it yourself when you give the endpoints.
   */
  resource?: string;
  /**
   * Where the OAuth `code` is received. `"localhost"` starts a callback server on this machine;
   * `"manual"` asks on the terminal for the callback URL, and prints the sign-in URL with the question.
   */
  redirectMode: "manual" | "localhost";
  /**
   * Receives the URL where the user signs in, to open or show it. Without it the URL goes to the
   * diagnostics sink. With `redirectMode: "localhost"` and neither one, the flow rejects at once with
   * `ConfigurationError` code `oauth_url_not_shown`. The authorization server's metadata can name this
   * URL: check it before handing it to a shell.
   */
  onAuthorizationUrl?: (url: string) => void | Promise<void>;
  /**
   * Localhost callback port (0 = random free port, default). A port that is taken ends the flow with
   * `ConfigurationError` code `oauth_bind_failed`.
   */
  localhostPort?: number;
  /** Flow timeout in ms (default 300_000 = 5min). */
  timeoutMs?: number;
}

/**
 * HTTP or SSE MCP server.
 *
 * @public
 */
export type McpHttpServerConfig = {
  /**
   * `"http"` (the default) is Streamable HTTP. `"sse"` is the older HTTP+SSE transport, where a `GET`
   * on `url` opens the event stream that names the endpoint to post to.
   */
  type?: "http" | "sse";
  url: string;
  /** Passed through. `Authorization` works here. */
  headers?: Record<string, string>;
  auth?: McpAuthConfig;
  /**
   * #59 — per-request timeout in ms, enforced via `AbortSignal.timeout`. A
   * fetch that does not respond within this window rejects with a typed
   * `NetworkError` (`code: "mcp_timeout"`). Default 30_000.
   */
  requestTimeoutMs?: number;
  /**
   * Pin the MCP protocol revision, for a server that misbehaves on the newest. Default: the client
   * asks the server, uses `"2026-07-28"` when it speaks it and opens with `initialize` otherwise,
   * offering `"2025-06-18"`. With `"2026-07-28"` pinned there is no fallback. With an older pin the
   * server may still answer another older supported revision. A server that shares no revision with
   * the client rejects `initialize` with `NetworkError` code `mcp_protocol_unsupported`.
   */
  protocolVersion?: "2026-07-28" | "2025-06-18" | "2025-03-26" | "2024-11-05";
  /**
   * The name and version this client gives the server in `initialize`, for a product that wants
   * servers to see its own name. Default `{ name: "loopzero-sdk", version: <the SDK version> }`.
   */
  clientInfo?: McpImplementationInfo;
  /**
   * Run the calls a model makes to this server's tools in ONE step one at a time, in the order the
   * model listed them, instead of at once. Set it for a stateful server whose tools act on shared
   * state, such as a browser MCP server where a snapshot must wait for the navigation before it.
   * Calls to other servers or non-MCP tools in the same step are not held behind it. Default `false`.
   */
  sequential?: boolean;
  /**
   * Filter the tools this server offers, by the server's own tool names. `include` keeps only the
   * listed names; `exclude` drops names and is applied after `include`. A call to a filtered-out
   * name is refused before any request reaches the server.
   */
  tools?: {
    /** Only these tool names (as the server lists them) are offered. */
    include?: string[];
    /** These names are never offered. Applied after include. */
    exclude?: string[];
  };
};

/**
 * Union of MCP server configs.
 *
 * @public
 */
export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig;

/**
 * A server's request for user input in the middle of a tool call (MCP elicitation, 2025-06-18).
 *
 * @public
 */
export interface McpElicitationRequest {
  /** The configured name of the MCP server that asks. */
  readonly serverName: string;
  /** The question to show the user. */
  readonly message: string;
  /** JSON Schema of the answer: a flat object of primitive properties, per the spec. */
  readonly requestedSchema: Record<string, unknown>;
}

/**
 * The answer to an {@link McpElicitationRequest}. `accept` carries the content; it is checked
 * against `requestedSchema` (required keys present, primitive types match) before it is sent.
 *
 * @public
 */
export type McpElicitationResult =
  | { readonly action: "accept"; readonly content: Record<string, unknown> }
  | { readonly action: "decline" }
  | { readonly action: "cancel" };

/**
 * Answers MCP elicitation requests. The signal aborts when the run is cancelled or the client
 * closes. A handler that throws answers `cancel` and the error is reported on the diagnostics
 * channel.
 *
 * @public
 */
export type McpElicitationHandler = (
  request: McpElicitationRequest,
  signal: AbortSignal,
) => Promise<McpElicitationResult>;
