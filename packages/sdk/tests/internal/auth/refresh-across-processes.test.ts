import { type ChildProcess, fork } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { authFilePath, writeCredential } from "../../../src/internal/auth/credential-store.js";
import { ensureFreshCredential } from "../../../src/internal/auth/oauth-engine.js";
import type {
  CredentialStoreConfig,
  HttpDeps,
  OAuthProviderConfig,
  ResolvedCredential,
} from "../../../src/internal/auth/types.js";

/**
 * Refresh tokens rotate: the provider accepts each one once. Two processes that share one
 * credential store (two apps on one machine, or two workers of one app) must not both spend the
 * same refresh token, or the second one is left holding a dead credential. These tests use a real
 * second process and the real lock file next to `auth.json`.
 */

const roots: string[] = [];
const children: ChildProcess[] = [];
const NOW = Date.now();

afterEach(() => {
  for (const child of children.splice(0)) child.kill();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const config: OAuthProviderConfig = {
  provider: "openai",
  authorizeEndpoint: "https://auth.test/authorize",
  tokenEndpoint: "https://auth.test/token",
  clientId: "cid-1",
  scopes: ["openid"],
  redirectUri: "https://app.test/cb",
};

function newStore(): CredentialStoreConfig {
  const home = mkdtempSync(join(tmpdir(), "oauth-xproc-"));
  roots.push(home);
  return { home, dirName: ".loopzero-auth", fileName: "auth.json" };
}

function expired(): ResolvedCredential {
  return {
    kind: "oauth",
    provider: "openai",
    apiKey: "OLD-ACCESS",
    source: "test",
    inferred: false,
    expiresAt: NOW - 1_000,
  };
}

/**
 * Starts a process that plays the other app: it takes the lock on the store, holds it while it
 * "refreshes", writes the rotated credential and releases the lock. Resolves once it holds it.
 */
async function otherProcessRefreshing(path: string, holdMs: number): Promise<void> {
  const scriptDir = mkdtempSync(join(tmpdir(), "oauth-xproc-script-"));
  roots.push(scriptDir);
  const script = join(scriptDir, "holder.cjs");
  const lockfile = createRequire(import.meta.url).resolve("proper-lockfile");
  writeFileSync(
    script,
    `const lockfile = require(${JSON.stringify(lockfile)});
const fs = require("node:fs");
(async () => {
  const release = await lockfile.lock(process.argv[2], { lockfilePath: process.argv[2] + ".lock", realpath: false });
  process.send("locked");
  await new Promise((r) => setTimeout(r, Number(process.argv[3])));
  fs.writeFileSync(process.argv[2], JSON.stringify({ type: "oauth", provider: "openai",
    access: "ROTATED-BY-OTHER", refresh: "REF-2", expires: Date.now() + 3600000 }), { mode: 0o600 });
  await release();
  process.send("released");
})();`,
  );
  const child = fork(script, [path, String(holdMs)], { stdio: "ignore" });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.once("message", () => resolve());
    child.once("exit", (code) => reject(new Error(`lock holder exited early with ${code}`)));
  });
}

describe("OAuth refresh shared between processes", () => {
  it("uses the credential another process refreshed while this one waited, without a refresh call", async () => {
    const store = newStore();
    writeCredential(
      { type: "oauth", provider: "openai", access: "OLD-ACCESS", refresh: "REF-1", expires: NOW },
      store,
    );
    await otherProcessRefreshing(authFilePath(store), 400);
    let refreshCalls = 0;
    const deps: HttpDeps = {
      now: () => Date.now(),
      fetch: (async () => {
        refreshCalls++;
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }) as unknown as typeof fetch,
    };

    const fresh = await ensureFreshCredential(expired(), { config, store }, deps);

    expect(fresh.apiKey).toBe("ROTATED-BY-OTHER");
    expect(refreshCalls).toBe(0);
  });

  it("refreshes once and stores the rotated token when no other process holds the store", async () => {
    const store = newStore();
    writeCredential(
      { type: "oauth", provider: "openai", access: "OLD-ACCESS", refresh: "REF-1", expires: NOW },
      store,
    );
    const presented: string[] = [];
    const deps: HttpDeps = {
      now: () => Date.now(),
      fetch: (async (_url: string, init: RequestInit) => {
        presented.push(new URLSearchParams(String(init.body)).get("refresh_token") ?? "");
        return new Response(
          JSON.stringify({ access_token: "NEW", refresh_token: "REF-2", expires_in: 3600 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    };

    const fresh = await ensureFreshCredential(expired(), { config, store }, deps);

    expect(fresh.apiKey).toBe("NEW");
    expect(presented).toEqual(["REF-1"]);
    const stored = JSON.parse(readFileSync(authFilePath(store), "utf8")) as { refresh: string };
    expect(stored.refresh).toBe("REF-2");
  });
});
