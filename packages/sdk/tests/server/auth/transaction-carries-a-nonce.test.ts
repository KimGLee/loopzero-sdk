import { describe, expect, it } from "vitest";
import type {
  AuthProvider,
  OAuthTransaction,
  SessionManager,
} from "../../../src/server/auth/index.js";
import { Auth } from "../../../src/server/auth/index.js";

const SECRET = "test-secret-32-chars-abcdefghijK";
const ORIGIN = "https://app.example.com";

function recordingAuth(seen: OAuthTransaction[], callbacks: OAuthTransaction[]) {
  const provider: AuthProvider<{ id: string }, "oidc"> = {
    name: "oidc",
    createAuthorizationURL: (tx) => {
      seen.push(tx);
      return new URL(`https://idp.example.com/auth?state=${tx.state}`);
    },
    async handleCallback(_req, tx) {
      callbacks.push(tx);
      return { profile: { id: "u1" }, providerName: "oidc" };
    },
  };
  const session: SessionManager<{ id: string }> = {
    getSession: async () => null,
    createSession: async () => {},
    destroySession: () => {},
    rotateSession: async () => null,
    getCookieSecret: () => SECRET,
    async createSessionWeb(headers, data) {
      headers.append("Set-Cookie", `sid=${data.id}; HttpOnly`);
    },
  };
  return Auth.create<{ id: string }>({
    session,
    providers: [provider],
    onSignIn: async ({ profile }) => ({ id: (profile as { id: string }).id }),
  });
}

describe("OAuth transaction nonce", () => {
  it("gives every new transaction its own nonce, distinct from the state", async () => {
    const seen: OAuthTransaction[] = [];
    const auth = recordingAuth(seen, []);
    await auth.startSignInWeb("oidc", new Request(`${ORIGIN}/login`));
    await auth.startSignInWeb("oidc", new Request(`${ORIGIN}/login`));

    const [first, second] = seen;
    expect(first?.nonce).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(first?.nonce).not.toBe(first?.state);
    expect(second?.nonce).not.toBe(first?.nonce);
  });

  it("hands the provider the same nonce on the callback", async () => {
    const seen: OAuthTransaction[] = [];
    const callbacks: OAuthTransaction[] = [];
    const auth = recordingAuth(seen, callbacks);
    const res = await auth.startSignInWeb("oidc", new Request(`${ORIGIN}/login`));
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const state = new URL(res.headers.get("location") ?? "").searchParams.get("state") ?? "";

    await auth.finishSignInWeb(
      "oidc",
      new Request(`${ORIGIN}/cb?code=c&state=${state}`, { headers: { cookie } }),
      new Headers(),
    );

    expect(seen[0]?.nonce).toEqual(expect.any(String));
    expect(callbacks[0]?.nonce).toBe(seen[0]?.nonce);
  });
});
