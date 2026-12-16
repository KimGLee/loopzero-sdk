/**
 * Eager registration of builtin providers (T3.3). Side-effect import:
 * importing this module registers the 4 builtins with the registry.
 *
 * Lazy user-plugin discovery is handled by `discovery.ts` (T3.4).
 *
 * Internal module, not part of the public API.
 */

import { globalSingleton } from "../../global-singleton.js";
import { registerCatalogProviders } from "../catalog-loader.js";
import { getProviderProfile, listProviders, registerProvider } from "../registry.js";
import type { ProviderProfile } from "../types.js";
import { ABLITERATION } from "./abliteration.js";
import { ANTHROPIC } from "./anthropic.js";
import { BEDROCK } from "./bedrock.js";
import { BIFROST } from "./bifrost.js";
import { CEREBRAS } from "./cerebras.js";
import { COHERE } from "./cohere.js";
import { DEEPINFRA } from "./deepinfra.js";
import { GEMINI } from "./gemini.js";
import { GOOGLE } from "./google.js";
import { GROQ } from "./groq.js";
import { LLAMA_APP } from "./llama-app.js";
import { LLAMACPP } from "./llamacpp.js";
import { LMSTUDIO } from "./lmstudio.js";
import { META } from "./meta.js";
import { MISTRAL } from "./mistral.js";
import { NEON } from "./neon.js";
import { OLLAMA } from "./ollama.js";
import { OMLX } from "./omlx.js";
import { OPENAI } from "./openai.js";
import { OPENAI_CHATGPT } from "./openai-chatgpt.js";
import { OPENROUTER } from "./openrouter.js";
import { PARTICLE } from "./particle.js";
import { PERPLEXITY } from "./perplexity.js";
import { POOLSIDE } from "./poolside.js";
import { REQUESTY } from "./requesty.js";
import { TOGETHER } from "./together.js";
import { VERTEX } from "./vertex.js";
import { XAI } from "./xai.js";

// M45 review M2 — the guard lives on globalThis like the registry itself (M44 B1): a process importing both
// bundle copies (`loopzero-sdk` + `loopzero-sdk/models`) must not re-register 19 builtins with bogus
// "overridden by user plugin" WARNs.
const _registeredState = globalSingleton("loopzero-sdk.providers.builtins-registered", () => ({
  done: false,
}));

const _builtinNames = globalSingleton(
  "loopzero-sdk.providers.builtin-names",
  () => new Set<string>(),
);
const _builtinProfiles = globalSingleton(
  "loopzero-sdk.providers.builtin-profiles",
  () => new WeakSet<ProviderProfile>(),
);

/**
 * True when `name` was registered by the SDK itself (builtins and the JSON catalog) rather than by
 * user code such as `Provider.create`. Used to scope strict API-key shape checks to providers whose
 * key format the SDK can attribute. @internal
 */
export function isBuiltinProviderName(name: string): boolean {
  registerBuiltins();
  return _builtinNames.has(name.toLowerCase());
}

/**
 * True while `name` still resolves to the profile the SDK ships. False once the app registers its own
 * profile under that name, which makes the name the app's explicit choice. @internal
 */
export function isShippedProvider(name: string): boolean {
  registerBuiltins();
  const profile = getProviderProfile(name);
  return profile !== undefined && _builtinProfiles.has(profile);
}

export function registerBuiltins(): void {
  if (_registeredState.done) return;
  _registeredState.done = true;
  // First-party builtins (take priority — registered first)
  registerProvider(ANTHROPIC);
  registerProvider(OPENAI);
  registerProvider(OPENAI_CHATGPT);
  registerProvider(OPENROUTER);
  registerProvider(GEMINI);
  registerProvider(OLLAMA);
  registerProvider(META);
  registerProvider(LMSTUDIO);
  registerProvider(LLAMACPP);
  registerProvider(BEDROCK);
  registerProvider(VERTEX);
  // M45 — the data-provider fleet (one file each on the openai-compatible base).
  registerProvider(GOOGLE);
  registerProvider(MISTRAL);
  registerProvider(GROQ);
  registerProvider(COHERE);
  registerProvider(DEEPINFRA);
  registerProvider(TOGETHER);
  registerProvider(XAI);
  registerProvider(PERPLEXITY);
  registerProvider(CEREBRAS);
  // OpenClaw parity: three hosted OpenAI-compatible APIs and two self-hosted servers.
  registerProvider(ABLITERATION);
  registerProvider(PARTICLE);
  registerProvider(REQUESTY);
  registerProvider(BIFROST);
  registerProvider(OMLX);
  // OpenClaw parity, second batch: a branch-scoped gateway, a hosted coding-model API and a desktop app.
  registerProvider(NEON);
  registerProvider(POOLSIDE);
  registerProvider(LLAMA_APP);
  // Dynamic catalog — 40+ providers from JSON (T10.1, ADR D447)
  registerCatalogProviders();
  for (const p of listProviders()) {
    _builtinNames.add(p.name);
    _builtinProfiles.add(p);
    for (const a of p.aliases ?? []) _builtinNames.add(a);
  }
}

/** Test-only reset. @internal */
export function _resetBuiltinsRegistered(): void {
  _registeredState.done = false;
}

export {
  ANTHROPIC,
  BEDROCK,
  GEMINI,
  LLAMACPP,
  LMSTUDIO,
  META,
  OLLAMA,
  OPENAI,
  OPENAI_CHATGPT,
  OPENROUTER,
  VERTEX,
};
