import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setDiagnosticsSink } from "../../src/index.js";
import { runPkceFlow } from "../../src/mcp-auth.js";
import type { McpOAuthConfig } from "../../src/types/mcp.js";

let base: string;
let stop: () => void;

beforeEach(async () => {
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url ?? "/", base);
    if (pathname !== "/authorize") return void res.end(JSON.stringify({ access_token: "t" }));
    const callback = new URL(searchParams.get("redirect_uri") ?? "");
    callback.searchParams.set("state", searchParams.get("state") ?? "");
    callback.searchParams.set("code", "c");
    res.writeHead(302, { location: callback.href }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stop = () => server.close();
});
afterEach(() => {
  stop();
  // The sink `vitest.setup.ts` installs.
  setDiagnosticsSink((message) => void process.stderr.write(message));
});

const flow = (extra: Partial<McpOAuthConfig> = {}) =>
  runPkceFlow("notion", "cid", [], {
    authorizationEndpoint: `${base}/authorize`,
    tokenEndpoint: `${base}/token`,
    redirectMode: "localhost",
    timeoutMs: 5000,
    ...extra,
  });

describe("the URL of an MCP sign-in", () => {
  it("goes to onAuthorizationUrl", async () => {
    setDiagnosticsSink(undefined);

    const tokens = await flow({
      onAuthorizationUrl: async (url) => {
        await fetch(url);
      },
    });

    expect(tokens.accessToken).toBe("t");
  });

  it("goes to the diagnostics sink without a handler", async () => {
    setDiagnosticsSink((message) => {
      const url = message.match(/http:\/\/\S+/)?.[0];
      if (url !== undefined) void fetch(url);
    });

    expect((await flow()).accessToken).toBe("t");
  });

  it("names the port of localhostPort, which has to be free", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    const localhostPort = (taken.address() as AddressInfo).port;
    let redirect = "";
    const signIn = () =>
      flow({
        localhostPort,
        onAuthorizationUrl: async (url) => {
          redirect = new URL(url).searchParams.get("redirect_uri") ?? "";
          await fetch(url);
        },
      });

    await expect(signIn()).rejects.toMatchObject({ code: "oauth_bind_failed" });
    await new Promise((resolve) => taken.close(resolve));
    await signIn();

    expect(redirect).toBe(`http://127.0.0.1:${localhostPort}/callback`);
  });

  it("is refused at once when nobody would see it", async () => {
    setDiagnosticsSink(undefined);

    await expect(flow()).rejects.toMatchObject({ code: "oauth_url_not_shown" });
  });
});
