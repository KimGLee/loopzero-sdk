/**
 * Fixture-mode detection.
 *
 * When `LOOPZERO_API_BASE_URL` is NOT set and the API key matches the
 * `loopzero_test_*` pattern, the SDK runs in fixture mode — it returns
 * deterministic, baked-in responses that match the golden fixtures under
 * `tests/golden/`. This is documented behavior and part of the contract
 * (analogous to Stripe's test keys), NOT a test-side mock.
 *
 * When `LOOPZERO_API_BASE_URL` is set (e.g. pointing at a test HTTP server
 * or a real LoopScale PaaS instance), the SDK always performs real HTTP
 * requests — fixture mode is short-circuited.
 *
 *
 * WHAT THIS FILE NO LONGER ANSWERS. It used to answer three unrelated questions in 229 lines: this
 * one, "what base URL is configured" (now `internal/base-url.ts`, whose real consumer is the
 * production HTTP module) and "does this process hold a real provider credential" (now
 * `internal/auth/credential-availability.ts`, where its dependency already pointed).
 * `shouldUseRealLocalRuntime` stays here because it COMPOSES the three — it is the decision, not the
 * policy.
 *
 * Internal module, not part of the public API.
 */

import { getConfiguredBaseUrl } from "../../base-url.js";

const FIXTURE_API_KEY_PREFIX = "loopzero_test_";

/**
 * Returns `true` when the given API key is a fixture-mode key.
 *
 * @internal
 */
export function isFixtureApiKey(apiKey: string | undefined): boolean {
  if (apiKey === undefined) return false;
  return apiKey.startsWith(FIXTURE_API_KEY_PREFIX);
}

/**
 * Returns `true` when the SDK should respond from baked-in fixture data
 * instead of performing a real HTTP request.
 *
 * Rule: fixture mode is on iff (no explicit base URL configured) AND
 * (API key matches the fixture-key pattern).
 *
 * @internal
 */
export function shouldUseFixtureMode(apiKey: string | undefined): boolean {
  if (getConfiguredBaseUrl() !== undefined) return false;
  return isFixtureApiKey(apiKey);
}

/**
 * Returns `true` when the local runtime should drive the real LLM agent loop: always, except for a
 * fixture-mode key.
 *
 * A missing key is not a request for fixtures. Some providers take no key from the caller (a login on
 * disk, AWS and Google credentials, a local server), and an agent resumed without its key has to fail:
 * both used to get a canned answer reported as `finished`, with no request sent. The provider client
 * is the one that knows what it needs, and it names the missing credential in a typed error.
 *
 * @internal
 */
export function shouldUseRealLocalRuntime(apiKey: string | undefined): boolean {
  return !isFixtureApiKey(apiKey);
}
