/**
 * The one-time warnings the provider router prints while it builds a chain. Kept apart from
 * `router.ts` so that file stays a list of build steps.
 *
 * @internal
 */
import { diag } from "../diagnostics.js";
import { getProviderProfile } from "../providers/index.js";

/** Routes look provider names up in lowercase. */
export function normalizeProviderName(name: string): string {
  return name.toLowerCase();
}

// EC-C: one-shot warn keyed by provider name.
const warnedNoAuthApiKeys = new Set<string>();
export function warnNoAuthApiKeysIgnoredOnce(provider: string): void {
  if (warnedNoAuthApiKeys.has(provider)) return;
  warnedNoAuthApiKeys.add(provider);
  diag(
    `[loopzero-sdk] provider "${provider}" has authType: "none" — apiKeys ignored (no auth required for local runtime).\n`,
  );
}

/** Test-only reset. @internal */
export function _resetNoAuthApiKeyWarnings(): void {
  warnedNoAuthApiKeys.clear();
}

const warnedProviders = new Set<string>();
export function warnUnknownProvidersInApiKeys(apiKeys: Record<string, string[]> | undefined): void {
  if (apiKeys === undefined) return;
  for (const name of Object.keys(apiKeys)) {
    if (warnedProviders.has(name)) continue;
    const profile = getProviderProfile(name);
    if (profile === undefined) {
      warnedProviders.add(name);
      diag(
        `[loopzero-sdk] credential-pool: unknown provider "${name}" in apiKeys (no profile registered)\n`,
      );
    }
  }
}

/** A fallback naming no registered profile is dropped by `addClient`; say so, once per name. */
export function warnUnknownFallback(name: string): void {
  const key = `fallback:${normalizeProviderName(name)}`;
  if (warnedProviders.has(key)) return;
  if (getProviderProfile(normalizeProviderName(name)) !== undefined) return;
  warnedProviders.add(key);
  diag(
    `[loopzero-sdk] providers.fallback: unknown provider "${name}" (no profile registered) — dropped from the fallback chain\n`,
  );
}

/** Test-only reset. @internal */
export function _resetCredentialPoolWarnings(): void {
  warnedProviders.clear();
}
