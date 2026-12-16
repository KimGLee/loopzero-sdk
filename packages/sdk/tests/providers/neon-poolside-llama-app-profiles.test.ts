/**
 * The Neon AI Gateway, Poolside and Llama (desktop app) builtin profiles, observed on the wire.
 *
 * None of the three was called live: on 2026-12-02 there was no `NEON_AI_GATEWAY_TOKEN`,
 * `POOLSIDE_API_KEY` or running Llama app on the machine that wrote this. Every request goes to a
 * stubbed `fetch`, and the shapes asserted are the ones each vendor documents:
 *
 * - Neon: https://neon.com/docs/ai-gateway/get-started.md and models.md (read 2026-12-02): bearer
 *   `NEON_AI_GATEWAY_TOKEN`, `$NEON_AI_GATEWAY_BASE_URL/v1/chat/completions`, and the warning that
 *   some models stream `delta.content` as an array of typed blocks.
 * - Poolside: https://docs.poolside.ai/api/openai-api-examples.md (read 2026-12-02): bearer key,
 *   `https://inference.poolside.ai/v1/chat/completions`, `reasoning_content` streamed before
 *   `content`. The SSE chunks below are the ones that page prints, trimmed.
 * - Llama: OpenClaw `docs/providers/llama.md` and `extensions/llama-cpp/src/external-server/defaults.ts`
 *   (commit 29dd5746): `http://127.0.0.1:9931/v1`, no key, `LLAMA_APP_API_KEY` optional.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConfigurationError } from "../../src/errors.js";
import { LoopZero } from "../../src/index.js";
import { providerFromApiKeyPrefix } from "../../src/internal/auth/api-key-prefix.js";
import { resolveProviderChain } from "../../src/internal/llm/router.js";
import { _resetNoAuthApiKeyWarnings } from "../../src/internal/llm/router-warnings.js";
import type { LlmClient, LlmEvent, LlmMessage } from "../../src/internal/llm/types.js";
import {
  _resetBuiltinsRegistered,
  registerBuiltins,
} from "../../src/internal/providers/builtin/index.js";
import {
  _resetProvidersForTests,
  getProviderProfile,
} from "../../src/internal/providers/registry.js";
import { resolveCompressionModel } from "../../src/internal/runtime/compression/compression-model-registry.js";

const TRACKED_ENV = [
  "NEON_AI_GATEWAY_TOKEN",
  "NEON_AI_GATEWAY_BASE_URL",
  "POOLSIDE_API_KEY",
  "POOLSIDE_BASE_URL",
  "LLAMA_APP_API_KEY",
  "LLAMA_APP_HOST",
];
const ORIG_ENV: Record<string, string | undefined> = {};

const NEON_HOST = "https://br-winter-pond-aptw82ef-api.ai.c-2.us-east-2.aws.neon.tech";

const PLAIN_SSE =
  'data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n' +
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
  "data: [DONE]\n\n";

interface WireCapture {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function stubFetch(sse: string, capture: WireCapture): void {
  vi.stubGlobal("fetch", (async (
    u: unknown,
    init?: { headers?: Record<string, string>; body?: string },
  ) => {
    capture.url = String(u);
    capture.headers = Object.fromEntries(
      Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
    );
    capture.body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch);
}

const ONE_USER_MESSAGE: LlmMessage[] = [{ role: "user", content: [{ type: "text", text: "hi" }] }];

async function drain(
  client: LlmClient,
  model: string,
  messages: LlmMessage[] = ONE_USER_MESSAGE,
): Promise<LlmEvent[]> {
  const events: LlmEvent[] = [];
  const gen = client.stream({ model, messages }, new AbortController().signal);
  let r = await gen.next();
  while (!r.done) {
    events.push(r.value);
    r = await gen.next();
  }
  return events;
}

/** One turn through the real router; returns what reached the wire and what came back. */
async function sendOneTurn(options: {
  provider: string;
  baseUrl?: string;
  model?: string;
  sse?: string;
  messages?: LlmMessage[];
}): Promise<WireCapture & { events: LlmEvent[] }> {
  const capture: WireCapture = { url: "", headers: {}, body: {} };
  stubFetch(options.sse ?? PLAIN_SSE, capture);
  const [client] = resolveProviderChain({
    primary: options.provider,
    ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
  });
  if (client === undefined) throw new Error(`no client resolved for "${options.provider}"`);
  const events = await drain(client, options.model ?? "m", options.messages);
  return { ...capture, events };
}

function resolutionError(provider: string): unknown {
  try {
    resolveProviderChain({ primary: provider });
  } catch (err) {
    return err;
  }
  throw new Error(`resolving "${provider}" did not throw`);
}

function text(events: LlmEvent[], kind: "text_delta" | "reasoning_delta"): string {
  return events
    .filter((e): e is Extract<LlmEvent, { type: typeof kind }> => e.type === kind)
    .map((e) => e.text)
    .join("");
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

describe("neon: the AI Gateway of a Neon branch", () => {
  it("neon sends NEON_AI_GATEWAY_TOKEN to the branch host's /v1/chat/completions", async () => {
    process.env.NEON_AI_GATEWAY_TOKEN = "nt_live_example_not_real";
    process.env.NEON_AI_GATEWAY_BASE_URL = NEON_HOST;

    const { url, headers, body } = await sendOneTurn({ provider: "neon", model: "gpt-5-mini" });

    expect(url).toBe(`${NEON_HOST}/v1/chat/completions`);
    expect(headers.authorization).toBe("Bearer nt_live_example_not_real");
    expect(body.model).toBe("gpt-5-mini");
    expect(body.stream).toBe(true);
  });

  it("a NEON_AI_GATEWAY_BASE_URL that already ends in /v1 does not double the version segment", async () => {
    process.env.NEON_AI_GATEWAY_TOKEN = "nt_live_example_not_real";
    process.env.NEON_AI_GATEWAY_BASE_URL = `${NEON_HOST}/v1`;

    const { url } = await sendOneTurn({ provider: "neon" });

    expect(url).toBe(`${NEON_HOST}/v1/chat/completions`);
  });

  it("neon without a branch host fails with provider_base_url_missing naming NEON_AI_GATEWAY_BASE_URL", () => {
    process.env.NEON_AI_GATEWAY_TOKEN = "nt_live_example_not_real";

    const err = resolutionError("neon");

    expect(err).toBeInstanceOf(ConfigurationError);
    expect((err as ConfigurationError).code).toBe("provider_base_url_missing");
    expect((err as ConfigurationError).message).toContain("NEON_AI_GATEWAY_BASE_URL");
  });

  it("a per-call base URL reaches neon without NEON_AI_GATEWAY_BASE_URL", async () => {
    process.env.NEON_AI_GATEWAY_TOKEN = "nt_live_example_not_real";

    const { url } = await sendOneTurn({ provider: "neon", baseUrl: `${NEON_HOST}/v1` });

    expect(url).toBe(`${NEON_HOST}/v1/chat/completions`);
  });

  it("neon without a token fails with provider_unresolved naming NEON_AI_GATEWAY_TOKEN", () => {
    process.env.NEON_AI_GATEWAY_BASE_URL = NEON_HOST;

    const err = resolutionError("neon");

    expect(err).toBeInstanceOf(ConfigurationError);
    expect((err as ConfigurationError).code).toBe("provider_unresolved");
    expect((err as ConfigurationError).message).toContain("NEON_AI_GATEWAY_TOKEN");
  });

  it("a Neon token is attributed to neon by its nt_live_ prefix", () => {
    expect(providerFromApiKeyPrefix("nt_live_example_not_real")).toBe("neon");
  });

  it("text streamed as an array of typed content blocks reaches the answer", async () => {
    // Neon models.md: Claude models that reason stream some `delta.content` values as arrays of
    // `{ type: "reasoning" | "text", ... }` blocks. The text block is the answer.
    process.env.NEON_AI_GATEWAY_TOKEN = "nt_live_example_not_real";
    process.env.NEON_AI_GATEWAY_BASE_URL = NEON_HOST;
    const sse =
      'data: {"choices":[{"index":0,"delta":{"content":[{"type":"reasoning","summary":[]},{"type":"text","text":"Hel"}]}}]}\n\n' +
      'data: {"choices":[{"index":0,"delta":{"content":"lo"}}]}\n\n' +
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
      "data: [DONE]\n\n";

    const { events } = await sendOneTurn({ provider: "neon", model: "claude-haiku-5-5", sse });

    expect(text(events, "text_delta")).toBe("Hello");
  });
});

describe("poolside: Laguna models on Poolside-hosted inference", () => {
  it("poolside sends POOLSIDE_API_KEY to inference.poolside.ai with its slash-qualified model id", async () => {
    process.env.POOLSIDE_API_KEY = "pool-example-not-real";

    const { url, headers, body } = await sendOneTurn({
      provider: "poolside",
      model: "poolside/laguna-s-2.1",
    });

    expect(url).toBe("https://inference.poolside.ai/v1/chat/completions");
    expect(headers.authorization).toBe("Bearer pool-example-not-real");
    expect(body.model).toBe("poolside/laguna-s-2.1");
  });

  // Poolside's hosted inference takes no new accounts (getloopscale/loopzero-sdk#11), so a new user
  // reaches Laguna on a self-managed deployment, which serves the same API at
  // `https://<model-hostname>/v1` (https://docs.poolside.ai/api/overview.md, read 2026-12-07).
  it("POOLSIDE_BASE_URL points poolside at a self-managed deployment", async () => {
    process.env.POOLSIDE_API_KEY = "pool-example-not-real";
    process.env.POOLSIDE_BASE_URL = "https://laguna.example.internal/v1";

    const { url, headers } = await sendOneTurn({
      provider: "poolside",
      model: "poolside/laguna-s-2.1",
    });

    expect(url).toBe("https://laguna.example.internal/v1/chat/completions");
    expect(headers.authorization).toBe("Bearer pool-example-not-real");
  });

  it("a POOLSIDE_BASE_URL without /v1 gets the version segment once", async () => {
    process.env.POOLSIDE_API_KEY = "pool-example-not-real";
    process.env.POOLSIDE_BASE_URL = "https://laguna.example.internal";

    const { url } = await sendOneTurn({ provider: "poolside", model: "poolside/laguna-s-2.1" });

    expect(url).toBe("https://laguna.example.internal/v1/chat/completions");
  });

  it("a per-call base URL outranks POOLSIDE_BASE_URL", async () => {
    process.env.POOLSIDE_API_KEY = "pool-example-not-real";
    process.env.POOLSIDE_BASE_URL = "https://laguna.example.internal/v1";

    const { url } = await sendOneTurn({
      provider: "poolside",
      model: "poolside/laguna-s-2.1",
      baseUrl: "http://10.0.0.9:8000/v1",
    });

    expect(url).toBe("http://10.0.0.9:8000/v1/chat/completions");
  });

  it("poolside points a new user at the access methods, not at the closed hosted sign-up", () => {
    expect(getProviderProfile("poolside")?.signupUrl).toBe(
      "https://docs.poolside.ai/api/overview.md",
    );
  });

  it("poolside streams reasoning_content as reasoning, separate from the answer", async () => {
    process.env.POOLSIDE_API_KEY = "pool-example-not-real";
    const sse =
      'data: {"id":"chatcmpl-abc123","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"The user"}}]}\n\n' +
      'data: {"id":"chatcmpl-abc123","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"reasoning_content":" wants"}}]}\n\n' +
      'data: {"id":"chatcmpl-abc123","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Channels"}}]}\n\n' +
      'data: {"id":"chatcmpl-abc123","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
      'data: {"id":"chatcmpl-abc123","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":447,"completion_tokens":3,"total_tokens":450}}\n\n' +
      "data: [DONE]\n\n";

    const { events } = await sendOneTurn({ provider: "poolside", sse });

    expect(text(events, "reasoning_delta")).toBe("The user wants");
    expect(text(events, "text_delta")).toBe("Channels");
  });

  // https://docs.poolside.ai/api/openai-api-examples.md, read 2026-12-03, "Preserve reasoning in
  // agentic workflows": preserve `reasoning_content` from assistant responses in follow-up requests,
  // because dropping it can prevent the model from reasoning in later steps. The history below is
  // that page's "Send a tool result" example, with the reasoning the first response carried.
  const TOOL_ROUND_HISTORY: LlmMessage[] = [
    {
      role: "user",
      content: [{ type: "text", text: "what is the weather forecast for San Francisco" }],
    },
    {
      role: "assistant",
      content: [
        { type: "thinking", text: "The user wants a forecast, so I call get_forecast." },
        {
          type: "tool_use",
          id: "call_abc123",
          name: "get_forecast",
          input: { city: "San Francisco" },
        },
      ],
    },
    {
      role: "user",
      content: [{ type: "tool_result", toolUseId: "call_abc123", content: '{"temperature": 25}' }],
    },
  ];

  it("poolside sends the assistant turn's reasoning back as reasoning_content", async () => {
    process.env.POOLSIDE_API_KEY = "pool-example-not-real";

    const { body } = await sendOneTurn({ provider: "poolside", messages: TOOL_ROUND_HISTORY });

    const messages = body.messages as Array<Record<string, unknown>>;
    expect(messages[1]).toEqual({
      role: "assistant",
      content: "",
      reasoning_content: "The user wants a forecast, so I call get_forecast.",
      tool_calls: [
        {
          id: "call_abc123",
          type: "function",
          function: { name: "get_forecast", arguments: '{"city":"San Francisco"}' },
        },
      ],
    });
  });

  it("poolside sends no reasoning_content for an assistant turn that had no reasoning", async () => {
    process.env.POOLSIDE_API_KEY = "pool-example-not-real";
    const history: LlmMessage[] = [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      { role: "assistant", content: [{ type: "text", text: "Hello." }] },
      { role: "user", content: [{ type: "text", text: "again" }] },
    ];

    const { body } = await sendOneTurn({ provider: "poolside", messages: history });

    expect((body.messages as Array<Record<string, unknown>>)[1]).toEqual({
      role: "assistant",
      content: "Hello.",
    });
  });

  it("a chat-completions provider that does not ask for it never receives reasoning_content", async () => {
    // Native OpenAI rejects unknown message fields, so the replay stays opt-in per profile.
    process.env.NEON_AI_GATEWAY_TOKEN = "nt_live_example_not_real";
    process.env.NEON_AI_GATEWAY_BASE_URL = NEON_HOST;

    const { body } = await sendOneTurn({ provider: "neon", messages: TOOL_ROUND_HISTORY });

    expect((body.messages as Array<Record<string, unknown>>)[1]).not.toHaveProperty(
      "reasoning_content",
    );
  });

  it("poolside without a key fails with provider_unresolved naming POOLSIDE_API_KEY", () => {
    const err = resolutionError("poolside");

    expect(err).toBeInstanceOf(ConfigurationError);
    expect((err as ConfigurationError).code).toBe("provider_unresolved");
    expect((err as ConfigurationError).message).toContain("POOLSIDE_API_KEY");
  });
});

describe("llama-app: llama.cpp's desktop app", () => {
  it("llama-app is a no-auth chat-completions builtin on 127.0.0.1:9931", () => {
    const profile = getProviderProfile("llama-app");

    expect(profile?.authType).toBe("none");
    expect(profile?.apiMode).toBe("chat_completions");
    expect(profile?.baseUrl).toBe("http://127.0.0.1:9931");
  });

  it("llama-app with no configuration reaches 127.0.0.1:9931 with its placeholder bearer", async () => {
    const { url, headers, body } = await sendOneTurn({
      provider: "llama-app",
      model: "ggml-org/gemma-4-E4B-it-GGUF:Q8_0",
    });

    expect(url).toBe("http://127.0.0.1:9931/v1/chat/completions");
    expect(headers.authorization).toBe("Bearer llama-app");
    expect(body.model).toBe("ggml-org/gemma-4-E4B-it-GGUF:Q8_0");
  });

  it("llama-app sends LLAMA_APP_API_KEY when it is set", async () => {
    process.env.LLAMA_APP_API_KEY = "local-example-not-real";

    const { headers } = await sendOneTurn({ provider: "llama-app" });

    expect(headers.authorization).toBe("Bearer local-example-not-real");
  });

  it("LLAMA_APP_HOST points llama-app at another port", async () => {
    process.env.LLAMA_APP_HOST = "http://127.0.0.1:9940";

    const { url } = await sendOneTurn({ provider: "llama-app" });

    expect(url).toBe("http://127.0.0.1:9940/v1/chat/completions");
  });

  it("a llama-app model compresses with itself, like the other local runtimes", () => {
    expect(resolveCompressionModel("llama-app/ggml-org/gemma-4-E4B-it-GGUF:Q8_0")).toBe(
      "llama-app/ggml-org/gemma-4-E4B-it-GGUF:Q8_0",
    );
  });

  it("models.list for llama-app asks the app at the host LLAMA_APP_HOST names", async () => {
    process.env.LLAMA_APP_HOST = "http://studio.local:9931";
    const requested: string[] = [];
    vi.stubGlobal("fetch", (async (input: unknown) => {
      requested.push(String(input));
      return new Response(
        JSON.stringify({ object: "list", data: [{ id: "m", object: "model" }] }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }) as unknown as typeof fetch);

    await LoopZero.models.list({ provider: "llama-app" });

    expect(requested).toEqual(["http://studio.local:9931/v1/models"]);
  });
});
