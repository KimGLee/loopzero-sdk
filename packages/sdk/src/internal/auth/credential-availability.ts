/**
 * The provider credentials the "Missing API key" refusal looks for, so that it can name the ones the
 * caller did set (#338 item 5). A caller with `OPENROUTER_API_KEY` set and `LOOPZERO_API_KEY` unset
 * was refused by a message naming neither, and reported it as a three-hour diagnosis.
 *
 * Internal module, not part of the public API.
 */
export const PROVIDER_CREDENTIAL_ENV_VARS: readonly string[] = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
];

/** Those of {@link PROVIDER_CREDENTIAL_ENV_VARS} that are non-empty in this process. */
export function presentProviderCredentialEnvVars(): readonly string[] {
  return PROVIDER_CREDENTIAL_ENV_VARS.filter((name) => {
    const value = process.env[name];
    return typeof value === "string" && value.length > 0;
  });
}
