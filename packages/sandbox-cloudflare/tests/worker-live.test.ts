import { hostedSandboxConformanceCases } from "loopzero-sdk/testing";
import { describe, it } from "vitest";
import { connectCloudflareSandbox } from "../src/index.js";

/**
 * The same suite against a Worker that is running, local (`wrangler dev`) or deployed:
 * CLOUDFLARE_SANDBOX_URL and CLOUDFLARE_SANDBOX_TOKEN. Skipped without them.
 */
const url = process.env.CLOUDFLARE_SANDBOX_URL ?? "";
const token = process.env.CLOUDFLARE_SANDBOX_TOKEN ?? "";

describe.skipIf(url === "")("cloudflare sandbox on a running Worker", () => {
  const cases = hostedSandboxConformanceCases({
    connect: (options) => connectCloudflareSandbox({ url, token, ...options }),
    async expire(id) {
      const headers = { authorization: `Bearer ${token}` };
      await fetch(new URL(`/sandboxes/${id}`, url), { method: "DELETE", headers });
    },
  });
  for (const { name, run } of cases) it(name, run, 60_000);
});
