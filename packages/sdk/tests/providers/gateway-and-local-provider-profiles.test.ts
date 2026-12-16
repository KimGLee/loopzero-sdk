/**
 * The Abliteration, Particle, Requesty, Bifrost and oMLX builtin profiles, observed on the wire.
 *
 * `data-providers.contract.test.ts` pins each hosted profile's identity, endpoint and auth header.
 * This file pins what that table does not: the request body, a per-call base URL, how a 401 and a
 * 429 from each provider come back typed and named after it, and the no-key behaviour of the two
 * self-hosted servers. Every request goes to a stubbed `fetch`; nothing here reaches a network.
 *
 * Error bodies are the ones each vendor documents (read 2026-12-01): Abliteration
 * `api/errors.md`, Particle `authentication.md` and `errors.md`, Requesty
 * `features/error-codes.md`, and Bifrost's `BifrostError` schema from its OpenAPI page. oMLX
 * documents no error body, so its cases send none and rely on the status alone.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuthenticationError, type LoopZeroAgentError, RateLimitError } from "../../src/errors.js";
import { providerFromApiKeyPrefix } from "../../src/internal/auth/api-key-prefix.js";
import { OpenAIClient } from "../../src/internal/llm/openai.js";
import { resolveProviderChain } from "../../src/internal/llm/router.js";
import { _resetNoAuthApiKeyWarnings } from "../../src/internal/llm/router-warnings.js";
import type { LlmClient } from "../../src/internal/llm/types.js";
import {
  _resetBuiltinsRegistered,
  registerBuiltins,
} from "../../src/internal/providers/builtin/index.js";
import {
  _resetProvidersForTests,
  getProviderProfile,
} from "../../src/internal/providers/registry.js";
import { resolveCompressionModel } from "../../src/internal/runtime/compression/compression-model-registry.js";
import { redactSecrets } from "../../src/internal/security/index.js";

const TRACKED_ENV = [
  "ABLITERATION_API_KEY",
  "ABLIT_KEY",
  "PARTICLE_API_KEY",
  "REQUESTY_API_KEY",
  "BIFROST_VIRTUAL_KEY",
  "BIFROST_BASE_URL",
  "OMLX_API_KEY",
  "OMLX_HOST",
];
const ORIG_ENV: Record<string, string | undefined> = {};

const CHAT_SSE =
  'data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n' +
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
  "data: [DONE]\n\n";

interface WireCapture {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

function stubFetch(reply: Reply, capture: WireCapture): void {
  vi.stubGlobal("fetch", (async (
    u: unknown,
    init?: { headers?: Record<string, string>; body?: string },
  ) => {
    capture.url = String(u);
    capture.headers = Object.fromEntries(
      Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
    );
    capture.body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
    if (reply.status === 200) {
      return new Response(CHAT_SSE, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }
    return new Response(reply.body === undefined ? "" : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...(reply.headers ?? {}) },
    });
  }) as unknown as typeof fetch);
}

async function drain(client: LlmClient, model: string): Promise<void> {
  const gen = client.stream(
    { model, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] },
    new AbortController().signal,
  );
  let r = await gen.next();
  while (!r.done) r = await gen.next();
}

/** One successful turn through the real router; returns what reached the wire. */
async function sendOneTurn(options: {
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}): Promise<WireCapture> {
  const capture: WireCapture = { url: "", headers: {}, body: {} };
  stubFetch({ status: 200 }, capture);
  const [client] = resolveProviderChain({
    primary: options.provider,
    ...(options.apiKey !== undefined ? { apiKeys: { [options.provider]: [options.apiKey] } } : {}),
    ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
  });
  if (client === undefined) throw new Error(`no client resolved for "${options.provider}"`);
  await drain(client, options.model ?? "m");
  return capture;
}

/** Walks the decorators (`inner`) down to the chat-completions transport itself. */
function unwrapToTransport(client: LlmClient | undefined): OpenAIClient {
  let current: unknown = client;
  for (let depth = 0; depth < 8 && current !== undefined; depth++) {
    if (current instanceof OpenAIClient) return current;
    current = (current as { inner?: unknown }).inner;
  }
  throw new Error("no OpenAIClient transport under the resolved client");
}

/**
 * The error one failed request produces, read from the transport under the retry decorator.
 *
 * The decorator retries 429 with backoff; the mapping under test happens below it, in the
 * transport, so the transport is driven directly to keep the test free of timed waits.
 */
async function failedRequestError(provider: string, reply: Reply): Promise<LoopZeroAgentError> {
  const capture: WireCapture = { url: "", headers: {}, body: {} };
  stubFetch(reply, capture);
  const [client] = resolveProviderChain({
    primary: provider,
    apiKeys: { [provider]: ["k-test-0123456789abcdef"] },
  });
  const transport = unwrapToTransport(client);
  try {
    await drain(transport, "m");
  } catch (err) {
    return err as LoopZeroAgentError;
  }
  throw new Error(`${provider}: a ${reply.status} reply did not throw`);
}

beforeEach(() => {
  _resetProvidersForTests();
  _resetBuiltinsRegistered();
  _resetNoAuthApiKeyWarnings();
  for (const k of TRACKED_ENV) {
    ORIG_ENV[k] = process.env[k];
    delete process.env[k];
  }
  registerBuiltins();
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const [k, v] of Object.entries(ORIG_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  _resetProvidersForTests();
  _resetBuiltinsRegistered();
});

describe("request shape of the new OpenAI-compatible providers", () => {
  for (const provider of ["abliteration", "particle", "requesty", "bifrost", "omlx"]) {
    it(`${provider} sends a streaming chat-completions body with the model id it was given`, async () => {
      const { body } = await sendOneTurn({ provider, apiKey: "k-test-0123456789abcdef" });

      expect(body.model).toBe("m");
      expect(body.stream).toBe(true);
      expect(body.stream_options).toEqual({ include_usage: true });
      expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
    });
  }

  it("particle receives its own slash-qualified model id unchanged", async () => {
    const { body } = await sendOneTurn({
      provider: "particle",
      apiKey: "k-test-0123456789abcdef",
      model: "particle-ai/particle-1",
    });

    expect(body.model).toBe("particle-ai/particle-1");
  });
});

describe("environment keys of the hosted providers", () => {
  it("abliteration reads ABLIT_KEY when ABLITERATION_API_KEY is unset", async () => {
    process.env.ABLIT_KEY = "ak_from_vendor_variable";

    const { headers } = await sendOneTurn({ provider: "abliteration" });

    expect(headers.authorization).toBe("Bearer ak_from_vendor_variable");
  });

  it("abliteration prefers ABLITERATION_API_KEY over ABLIT_KEY", async () => {
    process.env.ABLITERATION_API_KEY = "ak_primary_variable";
    process.env.ABLIT_KEY = "ak_from_vendor_variable";

    const { headers } = await sendOneTurn({ provider: "abliteration" });

    expect(headers.authorization).toBe("Bearer ak_primary_variable");
  });

  it("particle reads PARTICLE_API_KEY", async () => {
    process.env.PARTICLE_API_KEY = "pai-from-env";

    const { headers } = await sendOneTurn({ provider: "particle" });

    expect(headers.authorization).toBe("Bearer pai-from-env");
  });

  it("a hosted provider with no key configured fails with provider_unresolved", () => {
    expect(() => resolveProviderChain({ primary: "requesty" })).toThrow(
      expect.objectContaining({ name: "ConfigurationError", code: "provider_unresolved" }),
    );
  });
});

describe("per-call base URL", () => {
  it("particle reaches its US-only endpoint when the model names it", async () => {
    const { url } = await sendOneTurn({
      provider: "particle",
      apiKey: "k-test-0123456789abcdef",
      baseUrl: "https://us.api.particle.ai/v1",
    });

    expect(url).toBe("https://us.api.particle.ai/v1/chat/completions");
  });

  it("requesty reaches its EU endpoint when the model names it", async () => {
    const { url } = await sendOneTurn({
      provider: "requesty",
      apiKey: "k-test-0123456789abcdef",
      baseUrl: "https://router.eu.requesty.ai/v1",
    });

    expect(url).toBe("https://router.eu.requesty.ai/v1/chat/completions");
  });

  it("abliteration reaches an overriding base URL", async () => {
    const { url } = await sendOneTurn({
      provider: "abliteration",
      apiKey: "k-test-0123456789abcdef",
      baseUrl: "https://abliteration-proxy.internal/v1",
    });

    expect(url).toBe("https://abliteration-proxy.internal/v1/chat/completions");
  });
});

describe("typed errors for a rejected key and a rate limit", () => {
  const REJECTED_KEY: Record<string, Reply> = {
    abliteration: {
      status: 401,
      body: {
        error: {
          message: "Invalid API key",
          type: "invalid_request_error",
          param: null,
          code: "invalid_api_key",
        },
      },
    },
    particle: {
      status: 401,
      body: {
        error: {
          message: "Missing or invalid bearer credential",
          type: "authentication_error",
          code: "invalid_bearer_credential",
        },
      },
      headers: { "www-authenticate": "Bearer" },
    },
    requesty: { status: 401, body: { error: { origin: "router", message: "Unauthorized" } } },
    bifrost: {
      status: 401,
      body: {
        is_bifrost_error: true,
        status_code: 401,
        error: { message: "fixture: key rejected" },
      },
    },
    omlx: { status: 401 },
  };

  const RATE_LIMITED: Record<string, Reply> = {
    abliteration: {
      status: 429,
      body: { error: { message: "Rate limited", type: "rate_limit_error" } },
      headers: { "retry-after": "1" },
    },
    particle: {
      status: 429,
      body: {
        error: {
          message: "Rate limit exceeded: the serving fleet is at capacity",
          type: "rate_limit_error",
          code: "fleet_capacity_exhausted",
        },
      },
      headers: { "retry-after": "1" },
    },
    requesty: {
      status: 429,
      body: {
        error: {
          origin: "router",
          message: "Your organization reached its limit of concurrent requests",
        },
      },
    },
    bifrost: {
      status: 429,
      body: {
        is_bifrost_error: true,
        status_code: 429,
        error: { message: "fixture: rate limited" },
      },
    },
    omlx: { status: 429 },
  };

  for (const provider of Object.keys(REJECTED_KEY)) {
    it(`${provider} maps a 401 to an AuthenticationError named after the provider`, async () => {
      const err = await failedRequestError(provider, REJECTED_KEY[provider] as Reply);

      expect(err).toBeInstanceOf(AuthenticationError);
      expect(err.code).toBe(`${provider}_auth_failed`);
      expect(err.metadata?.provider).toBe(provider);
    });

    it(`${provider} maps a 429 to a retryable RateLimitError named after the provider`, async () => {
      const err = await failedRequestError(provider, RATE_LIMITED[provider] as Reply);

      expect(err).toBeInstanceOf(RateLimitError);
      expect(err.code).toBe(`${provider}_rate_limit`);
      expect(err.isRetryable).toBe(true);
    });
  }

  it("particle keeps the provider's 401 text in the error message", async () => {
    const err = await failedRequestError("particle", REJECTED_KEY.particle as Reply);

    expect(err.message).toContain("Missing or invalid bearer credential");
  });
});

describe("self-hosted servers: oMLX and Bifrost", () => {
  it("omlx is a no-auth chat-completions builtin on localhost:8000", () => {
    const p = getProviderProfile("omlx");

    expect(p?.authType).toBe("none");
    expect(p?.apiMode).toBe("chat_completions");
    expect(p?.baseUrl).toBe("http://localhost:8000");
  });

  it("omlx with no configuration reaches localhost:8000/v1/chat/completions", async () => {
    const { url } = await sendOneTurn({ provider: "omlx" });

    expect(url).toBe("http://localhost:8000/v1/chat/completions");
  });

  it("omlx with no key sends its placeholder bearer", async () => {
    const { headers } = await sendOneTurn({ provider: "omlx" });

    expect(headers.authorization).toBe("Bearer omlx");
  });

  it("omlx sends OMLX_API_KEY when the server requires a key", async () => {
    process.env.OMLX_API_KEY = "omlx-server-secret";

    const { headers } = await sendOneTurn({ provider: "omlx" });

    expect(headers.authorization).toBe("Bearer omlx-server-secret");
  });

  it("OMLX_HOST points omlx at another machine", async () => {
    process.env.OMLX_HOST = "http://mac-studio.local:8000";

    const { url } = await sendOneTurn({ provider: "omlx" });

    expect(url).toBe("http://mac-studio.local:8000/v1/chat/completions");
  });

  it("an OMLX_HOST that already ends in /v1 does not double the version segment", async () => {
    process.env.OMLX_HOST = "http://127.0.0.1:8001/v1";

    const { url } = await sendOneTurn({ provider: "omlx" });

    expect(url).toBe("http://127.0.0.1:8001/v1/chat/completions");
  });

  it("bifrost with no configuration reaches the OpenAI integration on localhost:8080", async () => {
    const { url } = await sendOneTurn({ provider: "bifrost" });

    expect(url).toBe("http://localhost:8080/openai/v1/chat/completions");
  });

  it("bifrost with no virtual key sends its placeholder bearer", async () => {
    const { headers } = await sendOneTurn({ provider: "bifrost" });

    expect(headers.authorization).toBe("Bearer bifrost");
  });

  it("bifrost sends BIFROST_VIRTUAL_KEY as the bearer", async () => {
    process.env.BIFROST_VIRTUAL_KEY = "sk-bf-virtual-key-for-tests";

    const { headers } = await sendOneTurn({ provider: "bifrost" });

    expect(headers.authorization).toBe("Bearer sk-bf-virtual-key-for-tests");
  });

  it("BIFROST_BASE_URL points bifrost at a remote gateway", async () => {
    process.env.BIFROST_BASE_URL = "https://bifrost.internal/openai";

    const { url } = await sendOneTurn({ provider: "bifrost" });

    expect(url).toBe("https://bifrost.internal/openai/v1/chat/completions");
  });

  it("a per-call base URL outranks BIFROST_BASE_URL", async () => {
    process.env.BIFROST_BASE_URL = "https://bifrost.internal/openai";

    const { url } = await sendOneTurn({
      provider: "bifrost",
      baseUrl: "http://10.0.0.7:8080/openai/v1",
    });

    expect(url).toBe("http://10.0.0.7:8080/openai/v1/chat/completions");
  });

  it("bifrost forwards a provider-qualified model id unchanged", async () => {
    const { body } = await sendOneTurn({ provider: "bifrost", model: "ollama/llama3.1:8b" });

    expect(body.model).toBe("ollama/llama3.1:8b");
  });

  it("an explicit apiKeys entry is ignored for bifrost, as for every no-auth provider", async () => {
    const { headers } = await sendOneTurn({
      provider: "bifrost",
      apiKey: "sk-bf-passed-explicitly",
    });

    expect(headers.authorization).toBe("Bearer bifrost");
  });
});

describe("credential and runtime details", () => {
  it("a Bifrost virtual key is attributed to bifrost, not to openai", () => {
    expect(providerFromApiKeyPrefix("sk-bf-0123456789abcdef")).toBe("bifrost");
  });

  it("an omlx model compresses with itself, like the other local runtimes", () => {
    expect(resolveCompressionModel("omlx/qwen3-8b")).toBe("omlx/qwen3-8b");
  });

  it("a Particle key is masked by secret redaction", () => {
    const key = `pai-${"A1b2C3d4E5".repeat(4)}xyz`;

    const out = redactSecrets(`calling Particle with ${key}`);

    expect(out).not.toContain(key);
  });
});
