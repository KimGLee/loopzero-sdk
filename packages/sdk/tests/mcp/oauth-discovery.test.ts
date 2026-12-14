import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConfigurationError } from "../../src/errors.js";
import { resolveBearer } from "../../src/internal/mcp/oauth-bearer.js";
import { _resetForTests } from "../../src/internal/mcp/token-storage.js";

interface FakeOptions {
  /** Send `WWW-Authenticate` with `resource_metadata` on the 401. */
  challenge: boolean;
  /** The authorization server advertises Client ID Metadata Document support. */
  clientMetadataSupported?: boolean;
}

interface Fake {
  url: string;
  tokenBodies: URLSearchParams[];
  close(): Promise<void>;
}

async function body(req: IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of req) text += String(chunk);
  return text;
}

/** One HTTP server that is an MCP resource, its metadata and its authorization server. */
async function startFake(options: FakeOptions): Promise<Fake> {
  const tokenBodies: URLSearchParams[] = [];
  let base = "";
  const json = (res: ServerResponse, status: number, value: unknown) => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(value));
  };
  type Route = (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  const routes: Record<string, Route> = {
    "/mcp": async (req, res) => {
      await body(req);
      if (options.challenge) {
        res.setHeader(
          "www-authenticate",
          `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
        );
      }
      json(res, 401, { error: "unauthorized" });
    },
    "/.well-known/oauth-protected-resource/mcp": async (_req, res) => {
      json(res, 200, { resource: `${base}/mcp`, authorization_servers: [`${base}/as`] });
    },
    "/.well-known/oauth-authorization-server/as": async (_req, res) => {
      json(res, 200, {
        issuer: `${base}/as`,
        authorization_endpoint: `${base}/as/authorize`,
        token_endpoint: `${base}/as/token`,
        code_challenge_methods_supported: ["S256"],
        client_id_metadata_document_supported: options.clientMetadataSupported === true,
      });
    },
    "/as/token": async (req, res) => {
      tokenBodies.push(new URLSearchParams(await body(req)));
      json(res, 200, { access_token: "discovered-token", expires_in: 3600 });
    },
  };
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", base).pathname;
    const route = routes[path];
    if (route === undefined) json(res, 404, { error: "not_found", path });
    else void route(req, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("bind failed");
  base = `http://127.0.0.1:${address.port}`;
  return {
    url: `${base}/mcp`,
    tokenBodies,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** Plays the browser: waits for the printed authorization URL and follows its redirect. */
async function approveInBrowser(printed: string[], deadlineMs = 5_000): Promise<URL> {
  const started = Date.now();
  for (;;) {
    const match = /(http:\/\/127\.0\.0\.1:\d+\/as\/authorize\?\S+)/.exec(printed.join(""));
    if (match?.[1] !== undefined) {
      const authorize = new URL(match[1]);
      const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
      callback.searchParams.set("code", "code-1");
      callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
      await fetch(callback);
      return authorize;
    }
    if (Date.now() - started > deadlineMs) throw new Error("no authorization URL was printed");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("MCP OAuth discovery", () => {
  let fake: Fake | undefined;
  let printed: string[];
  let restore: () => void;

  beforeEach(() => {
    _resetForTests();
    printed = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: unknown) => {
      printed.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    restore = () => {
      process.stderr.write = original;
    };
  });

  afterEach(async () => {
    restore();
    await fake?.close();
    fake = undefined;
    _resetForTests();
  });

  it("obtains a token from the server URL alone, with no endpoints configured", async () => {
    fake = await startFake({ challenge: true });

    const [bearer, authorize] = await Promise.all([
      resolveBearer(
        "srv-discovery",
        { CLIENT_ID: "client-1", oauth: { redirectMode: "localhost", timeoutMs: 5_000 } },
        fake.url,
      ),
      approveInBrowser(printed),
    ]);

    expect(bearer).toBe("Bearer discovered-token");
    expect(authorize.searchParams.get("resource")).toBe(fake.url);
    expect(fake.tokenBodies[0]?.get("resource")).toBe(fake.url);
  });

  it("finds the resource metadata at the well-known path when the 401 has no challenge", async () => {
    fake = await startFake({ challenge: false });

    const [bearer] = await Promise.all([
      resolveBearer(
        "srv-well-known",
        { CLIENT_ID: "client-1", oauth: { redirectMode: "localhost", timeoutMs: 5_000 } },
        fake.url,
      ),
      approveInBrowser(printed),
    ]);

    expect(bearer).toBe("Bearer discovered-token");
  });

  it("uses a client metadata URL as the client id when the server supports it", async () => {
    fake = await startFake({ challenge: true, clientMetadataSupported: true });
    const clientId = "https://app.example.test/oauth/client.json";

    const [, authorize] = await Promise.all([
      resolveBearer(
        "srv-cimd",
        { CLIENT_ID: clientId, oauth: { redirectMode: "localhost", timeoutMs: 5_000 } },
        fake.url,
      ),
      approveInBrowser(printed),
    ]);

    expect(authorize.searchParams.get("client_id")).toBe(clientId);
    expect(fake.tokenBodies[0]?.get("client_id")).toBe(clientId);
  });

  it("refuses a client metadata URL the authorization server does not support", async () => {
    fake = await startFake({ challenge: true, clientMetadataSupported: false });

    const refusal = await resolveBearer(
      "srv-cimd-unsupported",
      {
        CLIENT_ID: "https://app.example.test/oauth/client.json",
        oauth: { redirectMode: "localhost", timeoutMs: 5_000 },
      },
      fake.url,
    ).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(refusal).toBeInstanceOf(ConfigurationError);
    expect((refusal as ConfigurationError).code).toBe("oauth_client_metadata_unsupported");
  });

  it("says which URL failed when discovery finds no metadata", async () => {
    fake = await startFake({ challenge: false });
    const elsewhere = fake.url.replace("/mcp", "/other");

    const refusal = await resolveBearer(
      "srv-no-metadata",
      { CLIENT_ID: "client-1", oauth: { redirectMode: "localhost", timeoutMs: 5_000 } },
      elsewhere,
    ).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(refusal).toBeInstanceOf(ConfigurationError);
    expect((refusal as ConfigurationError).code).toBe("oauth_discovery_failed");
    expect((refusal as Error).message).toContain("oauth-protected-resource");
  });
});
