<p align="center">
  <a href="https://github.com/getloopscale/loopzero-sdk">
    <img src="https://raw.githubusercontent.com/getloopscale/loopzero-sdk/main/assets/logo.png" alt="LoopZero" height="96" />
  </a>
</p>

<p align="center">
  <h1 align="center">loopzero-sdk</h1>
  <p align="center">
    <strong>TypeScript SDK for the LoopScale agent harness</strong>
  </p>
  <p align="center">
    Same agent surface, local or cloud. No vendor lock-in.
  </p>
  <p align="center">
    <a href="https://github.com/getloopscale/loopzero-sdk/blob/main/LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-DE2329?style=flat-square"></a>
    <img alt="TypeScript" src="https://img.shields.io/badge/typescript-5.8%2B-3178C6?style=flat-square&logo=typescript&logoColor=white">
    <img alt="Node" src="https://img.shields.io/badge/node-22.19%2B-339933?style=flat-square&logo=node.js&logoColor=white">
    <img alt="Status" src="https://img.shields.io/badge/status-public%20beta-orange?style=flat-square">
  </p>
</p>

---

> **Public beta.** APIs may change before general availability.

For the full reference, see the [root README](https://github.com/getloopscale/loopzero-sdk#readme). The exported TypeScript types are the canonical contract.

## Squad cancellation and disposal

`Squad.run(input, options?)` takes `SquadRunOptions`:

- `signal` — aborting cancels the member run in flight; the run resolves with `status: "cancelled"`.
- `timeoutMs` — shorthand for a timer signal; on expiry the run resolves with `status: "cancelled"` and `timedOut: true`.

Members built from an `AgentDefinition` are always disposed after the run. Pass `ownsMembers: true` to `Squad.create` to also dispose the `SDKAgent` members you passed in (default `false`). A disposal failure never fails the run; it goes to `onDisposeError(error, memberIndex)` (default: a redacted diagnostic).

## Capability map

New here? The exported TypeScript types are the discovery front-door and the canonical contract — every harness primitive with its import path, signature and JSDoc example (`compactTranscript`, `buildRepoMap`, `isTransientError`, `loopzero-sdk/persistence`, ...), surfaced by your editor.

Two references ship inside the package — no network, pinned to the version you installed, and both
produced by the package build (not committed), so they cannot drift from what you actually got:

```
node_modules/loopzero-sdk/docs/harness-capability-map.md   # every public symbol + its exact import specifier
node_modules/loopzero-sdk/docs/error-codes.md              # every `code` an error can carry, and where it is raised
```

If you are an agent: read the capability map before writing an import. Several symbols are reachable
from more than one specifier, and a class emitted into a subpath entry is a DISTINCT nominal type
from the one in the root bundle — import a symbol and everything you pass it to from the same
specifier, or the call fails on a private field.

Agents that consume documentation should prefer the machine-readable corpora on the docs site ([llmstxt.org](https://llmstxt.org) convention): [`llms.txt`](https://docs.getloopscale.com/llms.txt) (curated index) and [`llms-full.txt`](https://docs.getloopscale.com/llms-full.txt) (every page inlined).

## Diagnostics: `setDiagnosticsSink`, `diag` and `diagFailure`

A host (for example a TUI) calls `setDiagnosticsSink(fn)` to keep library output off its screen or route it to its logs. A library built on the SDK emits through the same sink:

```ts
import { diag, diagFailure, Security, setDiagnosticsSink } from "loopzero-sdk";

setDiagnosticsSink((message) => statusPanel.append(message)); // host side

diag("[my-adapter] reconnecting"); // progress and degraded-mode notes; dropped when no sink is installed
diagFailure(`[my-adapter] handler threw: ${Security.redact(err.message)}`); // sink, or stderr without one
```

The SDK does not redact the message. A caller passing provider or platform text must redact it first, for example with `Security.redact`.

## `loopzero-sdk/telemetry-node`: register OTLP providers

`AgentOptions.telemetry` records spans through the global OpenTelemetry API, so nothing is exported until a provider is registered. `registerTelemetry` registers a global tracer provider (batch export to `<endpoint>/v1/traces`) and meter provider (`<endpoint>/v1/metrics`), both with a `service.name` resource and a 5 s export timeout, so exports never run on the turn path.

```ts
import { Agent } from "loopzero-sdk";
import { registerTelemetry } from "loopzero-sdk/telemetry-node";

const telemetry = await registerTelemetry({
  endpoint: "http://localhost:4318", // http(s) OTLP/HTTP base URL
  serviceName: "my-app",
  prometheusPort: 9464, // optional: http://127.0.0.1:9464/metrics, loopback only
});
const agent = await Agent.create({
  apiKey: process.env.LOOPZERO_API_KEY,
  model: { id: "openai/gpt-4o-mini" },
  telemetry: { enabled: true, includeContent: false, autoDetect: false },
});
// ... agent.send(...)
await telemetry.flush();
await telemetry.shutdown(); // never rejects
```

Export failures reach `onExportError` (default: the diagnostics sink) as one line with secrets redacted and URL userinfo shown as `***`. Install the optional peers `@opentelemetry/api`, `sdk-trace-base`, `sdk-metrics`, `resources`, `exporter-trace-otlp-http`, `exporter-metrics-otlp-http` and (for `prometheusPort`) `exporter-prometheus`; a missing one rejects with `ConfigurationError` code `telemetry_peer_missing`. `TelemetrySettings.exporter` is not read.

## Masking secrets: `Security.redact` and `Security.createMask`

`Security.redact(text)` masks known credential *shapes* (API keys, `Bearer`, `key=value`).
When the app knows the exact values it loaded, `Security.createMask(values)` masks those values:

```ts
import { Security } from "loopzero-sdk";

const mask = Security.createMask([botToken, apiKey]); // { placeholder = "[redacted]", minLength = 4 }
mask.text("token " + botToken); // longest value first
mask.deep({ args: ["k " + apiKey], n: 1 }); // structural copy, strings masked
const s = mask.stream(); // push(delta) releases what is safe, flush() the rest
const uninstall = mask.wrapStreams([process.stdout, process.stderr]); // write and end(chunk)
```

Values shorter than `minLength` (default 4) are ignored. A value split across stream chunks is held
back until it is known not to match. `wrapStreams` throws `ConfigurationError` for a stream that is
already wrapped; a write held back whole calls its callback before its bytes reach the stream.

## `modelFallback`: rerun a turn on another model

```ts
const agent = await Agent.create({
  model: "openai/gpt-4o",
  modelFallback: { models: ["anthropic/claude-3.5-sonnet"] },
});
```

When the primary model fails before it streams any assistant text or tool call (a provider or
network error), the same turn is rerun on the next model of `models`, in order. The retry runs on
the same agent, so the user message appears once in the transcript. The `Run` you hold stays the
same object; its `stream()`/`events()` carry the answering model's items. `RunResult.modelFallbackAttempts`
lists each failed attempt (`model`, `errorCode`).

It never falls over on `cancelled`, on a `ConfigurationError`, or after output has started.
When every model fails the run ends `error` and `RunResult.error.cause` is a
`ModelFallbackExhaustedError` naming each model and its code; its own `cause` is the primary's error.

This differs from `providers.fallback`, which only picks another provider when a route has none
available. It does not resend a run that failed.

### Retry and CircuitBreaker

`loopzero-sdk/retry` exports `Retry.run(fn, options)` for retrying transient failures, and `CircuitBreaker` for skipping a flaky key. After `maxTimeouts` (default 3) consecutive `recordTimeout(key)` calls, `shouldSkip(key)` is true for `cooldownMs` (default 60000); `recordSuccess(key)` resets it, and other keys are unaffected. `loopzero-sdk-memory` re-exports the same class.

```ts
import { CircuitBreaker } from "loopzero-sdk/retry";

const breaker = new CircuitBreaker({ maxTimeouts: 3, cooldownMs: 30_000 });
if (!breaker.shouldSkip("remote")) {
  // call the remote; on a timeout: breaker.recordTimeout("remote")
}
```

## Typed decisions: `evaluateDecision` and `decision_evaluate`

`evaluateDecision` asks a model one question whose answer has a declared kind and returns the
answer already checked against the question, with the model's reason. Code can branch on it.

The decision API is imported from `loopzero-sdk/decision`: `evaluateDecision`,
`DecisionEvaluateTool`, `decide` and the Liquid, native, rerank and Levanto backends below, with
their types and errors. Only `AgentOptions.decisions` and its `DecisionModelSettings` type are on
the root entry.

```ts
import { evaluateDecision } from "loopzero-sdk/decision";

const route = await evaluateDecision(
  {
    kind: "choice",
    question: "Which team should handle this ticket?",
    context: ticketText,
    options: { billing: "Invoices and refunds", support: "Outages and bugs" },
  },
  { model: "openrouter/google/gemini-2.5-flash-lite" },
);
route.value; // "billing" | "support"
route.reason; // the model's justification
```

| `kind` | Fields | `value` |
|---|---|---|
| `"boolean"` | `question` | `boolean` |
| `"choice"` | `question`, `options` (two or more labels, as an array or a record of label to description) | one of the labels |
| `"score"` | `question`, `min`, `max`, optional `integer` | a number from `min` to `max`, inclusive |

Every kind also takes `context` (a string, or any JSON value, serialized) and `instructions`. The
context goes to the model inside `<evidence>` tags and the model is told to treat it as data.

The result is `{ kind, value, reason, model, attempts, usage }`. Options: `model` (required),
`apiKey`, `providers`, `cwd`, `signal` and `maxRetries` (0 to 5, default 2).

The model answers through a forced tool call, as in `Agent.generateObject`, and the SDK then
checks the answer itself: a choice must be one of the labels as spelled, a score must lie in the
range (and be whole when `integer` is set), and the answer must carry a non-empty `reason`. Nothing
is coerced; `"true"` is not `true`. A rejected answer is sent back to the model with the reason and
retried up to `maxRetries` times. The errors are:

- `DecisionRequestError` (`decision_invalid_request`): the question or options are invalid (one
  choice, `min >= max`, a bad `maxRetries`, an empty model id). Thrown before any model call.
- `DecisionAnswerError` (`decision_invalid_answer`): no attempt produced a valid answer.
  `violations` lists each attempt with its kind (`no_answer`, `malformed_answer`,
  `choice_not_in_options`, `score_out_of_range`, `score_not_integer`), detail and raw answer.
- `DecisionRunError` (`decision_run_failed` or `decision_cancelled`): the run failed or `signal`
  cancelled it. A failed run is not retried; `cause` is the run's error and `isRetryable` follows it.

### The decision model of an agent

`decisions` on `Agent.create` gives the agent the `decision_evaluate` tool, which takes the same
question fields (`kind`, `question`, `context` as text, `instructions`, `options` as an array,
`min`, `max`, `integer`) and returns `{"kind","value","reason","model"}` as JSON. A question that
never gets a valid answer reaches the agent as a tool error, not as a value.

```ts
const agent = await Agent.create({
  model: "openai/gpt-4o",
  decisions: { model: "openrouter/google/gemini-2.5-flash-lite" },
});
```

`decisions.model` absent: the tool uses the model of the run that calls it (a per-send `model`
override included), then the agent's `model`. The tool reuses the agent's `apiKey`, `providers`
and first `local.cwd`. `decisions: {}` is enough to turn the tool on. `Agent.create` refuses, with
`invalid_decision_settings`, a `decisions` that is not an object, a bad `maxRetries`, a cloud
agent, and a `tools` entry already named `decision_evaluate`. To give the tool to an agent by hand
with a fixed model, use `DecisionEvaluateTool.create({ model })` from `loopzero-sdk/decision`.

Each decision runs a short-lived agent with no builtin tools and memory off, so it leaves no
transcript. A call costs at least two model round trips: the tool call and the reply that ends
that run.

## Budgets: reserving in-flight spend

`Budget.reserve` holds an estimate so concurrent calls cannot all pass a preflight that none has paid for:

```ts
const hold = Budget.reserve("copilot", 0.6); // throws BudgetExceededError in block mode if it would not fit
try {
  const actualUsd = await runCall();
  await hold.settle(actualUsd); // charges the ledger, fires threshold callbacks, drops the hold
} catch (err) {
  hold.release(); // drops the hold without charging; no-op after settle
  throw err;
}
```

Open holds count in `preflightCheck` and show as `heldUsd` in `Budget.snapshot()`.

## Install

```bash
npm install loopzero-sdk
```

## Quick start

```typescript
import { Agent } from "loopzero-sdk";

const agent = await Agent.create({
  apiKey: process.env.LOOPZERO_API_KEY!,
  model: { id: "openai/gpt-4o-mini" },
  local: { cwd: process.cwd() },
});

const run = await agent.send("Summarize what this repository does");

for await (const event of run.stream()) {
  console.log(event);
}
```

## Native Claude Code sessions

A local agent's conversation is a native Claude Code `.jsonl` transcript on disk — there is no proprietary session store. Point `baseDir` at `~/.claude` and the Claude Code CLI can `--continue` a session your agent wrote:

```typescript
const agent = await Agent.create({
  apiKey: process.env.LOOPZERO_API_KEY!,
  model: { id: "openai/gpt-4o-mini" },
  local: { cwd: process.cwd(), baseDir: "~/.claude" },
});
// After runs finish, `claude --continue` picks up the same session on disk.
```

Extended-thinking `--continue` is out of scope for now (thinking signatures are written but dropped on read — issue #122). See the exported session-persistence types for the full contract.

### Reading a stored session

`readSessionMessages` returns a session's active chain (the latest branch, after the last compaction boundary). Pass `scope: "all"` to get every message in file order, including earlier branches and pre-compaction turns. `readSessionHistory` also tells you why there are none:

```ts
import { readSessionHistory } from "loopzero-sdk";

const h = await readSessionHistory({ sessionId, cwd: projectDir });
// h.state: "absent" (no transcript), "present" (read; h.skippedLines counts dropped lines,
// a torn last line is 1) or "unreadable" (read error, or a non-empty file with no valid
// record; h.reason has the error without file contents). It does not throw for these.
```

## Incognito agents

To leave nothing on disk, keep the transcript in memory, keep the agent out of the persisted registry, and turn memory off:

```ts
import { Agent, InMemorySessionStore } from "loopzero-sdk";

const agent = await Agent.create({
  model: { id: "openai/gpt-4o-mini" },
  memory: { enabled: false },
  local: { sessionStore: new InMemorySessionStore(), registry: false },
});
```

Use a fresh `InMemorySessionStore` per agent; resume works only while you keep the same instance. `registry: false` keeps the agent out of `<cwd>/.loopzero/agents/registry.json`, but it stays visible to `Agent.list` in the current process. Tools, plugins and other features you enable can still write files of their own.

## Writing your own SessionStore

A `SessionStore` (Postgres, Redis, a KV store) must follow a few rules: a never-written agent reads as `[]`, a failed read throws instead of returning `[]`, appends keep order, and `SessionBusyError` from `acquire` propagates. `loopzero-sdk/testing` exports the rules as plain named cases that any test runner can loop over:

```ts
import { sessionStoreConformanceCases } from "loopzero-sdk/testing";
import { describe, it } from "vitest";
import { MyPostgresSessionStore } from "./my-store.js";

const cases = sessionStoreConformanceCases({
  // A fresh, empty store per case (use a new schema or key prefix each time).
  create: async () => new MyPostgresSessionStore(await freshSchema()),
  // Optional: a store pointed at a dead backend, to check that reads throw.
  createUnreachable: async () => new MyPostgresSessionStore("postgres://127.0.0.1:1/none"),
  // Set when every create() opens the same backend: enables the "survives a second create()"
  // and lease-contention cases.
  sharesBackend: true,
});

describe("MyPostgresSessionStore", () => {
  for (const c of cases) {
    if (c.skipReason) it.skip(`${c.name} (${c.skipReason})`, () => {});
    else it(c.name, () => c.run());
  }
});
```

Each case throws an `Error` naming the violated rule. Set `exclusiveLeases: false` if your store lets two instances hold one session's lease at once.

## Memory

Durable facts live under `<cwd>/.loopzero/memory/`. To keep several users of one agent app apart, give each agent a `userId`; each user then gets their own partition (`.loopzero/memory/users/<userId>/`) for facts, index and session summaries:

```ts
const alice = await Agent.create({ memory: { enabled: true, userId: "alice" } });
const bob = await Agent.create({ memory: { enabled: true, userId: "bob" } });
// Facts recorded by alice are never recalled or returned by memory_search for bob.
```

`userId` must match `[a-z0-9][a-z0-9-_]*`; other values (such as `../x`) are rejected.

### List and remove memory facts

```ts
import { listMemoryFacts, removeMemoryFact } from "loopzero-sdk";

const facts = await listMemoryFacts(process.cwd());
// [{ id, text, modified?, root, removable }, ...]
const removed = await removeMemoryFact(process.cwd(), facts[0].id); // true, or false for an unknown id
```

`listMemoryFacts` covers per-memory files and legacy `## Facts` bullets, in the order the agent reads them. `removeMemoryFact` deletes the file and its `MEMORY.md` index line (or one legacy bullet), serialized with the SDK's writes. Entries from another tool's store (for example the Claude Code CLI's) have `removable: false`, and removing one rejects with `MemoryFactNotRemovableError`. Removal also drops the entry's rows from the sqlite memory search index, so recall does not return it; a Lance index is not part of the built-in store and is not touched. Two identical legacy bullets in one root share an id, and removal takes the first. An id found in more than one root (the same file name in the write root and the Claude Code store) rejects with `MemoryFactAmbiguousError` naming every root, and removes nothing.


### Mirroring facts to a memory adapter

Set `memory.mirror` to link the built-in fact store to the agent's `kind: "memory"` plugins (Mem0, Honcho, Supermemory). Every fact the built-in store saves is also written to each adapter, with the agent's `memoryContext` and `userId` defaulting to `memory.userId`. A failed adapter write is reported on the diagnostics channel with the adapter id and never fails the local save or the run.

```ts
import { mem0Memory } from "loopzero-memory-mem0";

const agent = await Agent.create({
  memory: {
    enabled: true,
    userId: "alice",
    // write: true is the default; "adapters-first" reads the <memory> block from the
    // adapters (list() when available, else recall()) and falls back to local facts on
    // an error or an empty result.
    mirror: { recall: "adapters-first" },
  },
  plugins: [mem0Memory({ apiKey: process.env.MEM0_API_KEY! })],
});
```

### Saving facts from each turn with `memory.review`

Set `memory.review` and a small reviewer reads each finished turn and saves the durable facts in it ("I work in UTC-3"), so the main model spends no tool calls on it:

```ts
const agent = await Agent.create({
  memory: {
    enabled: true,
    userId: "alice",
    // model: the reviewer's model (default: the agent's model); instructions: replace the defaults.
    review: { after: "turn" },
  },
});
await agent.memory.reviewsIdle?.(); // wait for queued reviews, e.g. in tests or at shutdown
```

- A review is queued after each run that ends `finished` with a reply; runs that end `error` or `cancelled` queue none. The turn is passed to the reviewer inside `<turn>` tags, and the default instructions say to treat it as data.
- Reviews of one agent run one at a time; a new review waits for the previous one.
- The reviewer is an internal agent with no plugins and exactly one tool, `save_memory({ fact })`, which writes to the same memory directory and `userId` partition as the reviewed agent. A fact longer than 500 characters is refused with a tool error and nothing is stored.
- A failing review is reported on the diagnostics channel with the agent id. It never rejects the user's `wait()` and never blocks the next turn.
- `agent.dispose()` waits up to 5 seconds for queued reviews, then cancels the active one, drops the rest and reports how many on the diagnostics channel.
- Reviews are not mirrored to `memory.mirror` adapters.

## Model providers: Abliteration, Particle, Requesty, Bifrost and oMLX

These five speak OpenAI-compatible Chat Completions and are registered as builtins. Name the provider before the model id; only the first slash picks the provider, so ids that carry their own slash pass through unchanged.

| Prefix | Default endpoint | Key | Example model |
|---|---|---|---|
| `abliteration/` | `https://api.abliteration.ai/v1` | `ABLITERATION_API_KEY`, then `ABLIT_KEY` | `abliteration/abliterated-model-large-flash` |
| `particle/` | `https://api.particle.ai/v1` | `PARTICLE_API_KEY` | `particle/particle-ai/particle-1` |
| `requesty/` | `https://router.requesty.ai/v1` | `REQUESTY_API_KEY` | `requesty/gpt-6-luna` |
| `bifrost/` | `http://localhost:8080/openai` | `BIFROST_VIRTUAL_KEY` (optional) | `bifrost/ollama/llama3.1:8b` |
| `omlx/` | `http://localhost:8000` | `OMLX_API_KEY` (optional) | `omlx/<id from GET /v1/models>` |

Requesty requests carry `HTTP-Referer: https://getloopscale.com` and `X-Title: loopzero`, the analytics headers Requesty documents. For Particle's US-only endpoint (`https://us.api.particle.ai/v1`) or Requesty's EU endpoint (`https://router.eu.requesty.ai/v1`), set the model's `url`.

`LoopZero.models.list({ provider: "requesty" })` lists Requesty's managed policies from `GET https://router.requesty.ai/v1/models/managed`: every chat model `requesty/<id>` can route to, `@eu` policies included, with each one's context window, output limit, price per million tokens and reasoning, vision and tool-calling flags. Requesty documents that endpoint as public, so `REQUESTY_API_KEY` is sent when it is set and is not required. A value a row does not give is left out, never filled with 0.

## Liquid AI decision models

Liquid's `d1.2` and `d1.2-ultra` answer typed questions with calibrated probabilities and no generated text, through `POST https://api.liquid.ai/decisions/v1/systemone`. They are not chat models, so they are a decision backend rather than a provider prefix: `evaluateLiquidDecision(question, { model: "d1.2" })` takes the same `DecisionQuestion` as `evaluateDecision` and `evaluateRerankDecision` and returns `kind`, `value`, `reason` and `model`, plus Liquid's `estimate` (the probability of yes, the distribution over the options, or the position on the scale, with Liquid's `confidence`). `evaluateLiquidDecisions(questions, options)` asks every question that shares a `context` in one request, up to 128, so Liquid bills that context once.

- The key comes from `apiKey`, then `LIQUID_API_KEY`, then `LIQUIDAI_API_KEY`.
- A boolean answers `true` when the probability of yes reaches `booleanThreshold` (default 0.5).
- A score needs `integer: true`: its levels are the whole numbers from `min` to `max`, and the value is Liquid's weighted position, rounded. A score without it is refused with `LiquidUnsupportedQuestionError`; for a value on a continuous scale, use `estimateLiquidNumber`.
- `estimateLiquidNumber({ question, context, min, max }, { model: "d1.2" })` asks for a number from `min` to `max` and returns Liquid's median as `value` and the 10th and 90th percentiles as `interval`. Only `d1.2` and later answer it.
- Images Liquid refuses are refused before the request: a side more than 100 times the other, or more than 10,000 patches of 32 x 32 pixels across all images, as Liquid documents and answered on 2026-12-07.
- `images` (PNG, JPEG, WebP) and `audio` (WAV, MP3, FLAC, OGG), up to 8 each as base64 `data:` URLs, go to every question of the request.
- A body of 4.5 MB or more, Liquid's limit, is refused before it is sent. Failures and refusals reject with `LiquidDecisionError`, whose body never carries the API key.

## Native decision models: Celeris, Fastino, Levanto, Nace, SubQ

Five more decision models serve the same System One wire as Liquid, so the SDK answers `DecisionQuestion`s with them through one pair of functions: `evaluateNativeDecision(question, { provider })` and `evaluateNativeDecisions(questions, { provider })`, with `provider` one of `celeris`, `fastino`, `levanto`, `nace` or `subq`. The result has the same `kind`, `value`, `reason` and `model`, plus `provider`, the provider's `estimate` and the request's `usage`. Questions that share a `context` go in one request, up to each provider's limit.

| Provider | Default model | Key | Questions per request | Options | Score levels | Images |
|---|---|---|---|---|---|---|
| `celeris` | `celeris-1.1-decision` | `CELERIS_API_KEY` | 512 | 512 | 64 | 8, sent as `x_celeris.images` |
| `fastino` | `fastino/GLiDE` | `FASTINO_API_KEY`, sent as `X-API-Key` | 256 | 255 | 255 | 4, as `image_url` parts of the state |
| `levanto` | `levanto-sage-2` | `LEVANTO_API_KEY` | 64 | 256 | 26 | 1, through Sage's `/decide`, one question a request, 20 options at most |
| `nace` | `drex-max-v1.2` | `NACE_API_KEY` | 512 | 255 | 255 | 8 |
| `subq` | `subq-snap-1.3` | `SUBQ_API_KEY` | 256 | 2500 | 10 | 16, as `{ mediaType, base64 }` |

- A score needs `integer: true`, and a question past the provider's limits is refused with `NativeUnsupportedQuestionError` before any request. Celeris (8 MiB), Nace (4194304 bytes) and SubQ (13 MiB) refuse an oversized body before it is sent.
- `store` is Fastino's own option and defaults to `false` here, so Fastino keeps nothing; `reasoning` (`off`, `auto`, `on`) is Levanto's. Either one with another provider is refused rather than ignored.
- Levanto's System One endpoint takes no image, so with `images: [oneImage]` each question goes alone to Sage's `/decide`, with the image as content and the `context` as its text. Sage's image limits (4 MiB decoded, a longest edge of 8192 pixels, 4096 x 4096 pixels in all) are checked before the request.
- `/decide` also answers what System One has no question for: `sortLevantoItems({ instructions, items })` ranks 2 to 120 items and returns their ids in `order`, and `tagLevantoContent({ instructions, content, image, tags })` gives a verdict per tag (`probability`, and `applies` as `true`, `false` or `null`) on text, an image, or both. Both reject with `NativeDecisionError` (`provider: "levanto"`) like the other Levanto calls.
- SubQ's retired ids `subq-snap-1.1` and `subq-snap-preview` keep SubQ's earlier limits (128 questions, 255 options, 4 images), and a SubQ score answer must echo the levels sent as its `legend`.
- A Fastino score reads GLiDE's `expected_level`, the weighted position, rather than its `score`, which is the most probable level.
- Failures and refusals reject with `NativeDecisionError` (`provider`, `reason`, `statusCode`, `body`), whose body never carries the API key; 408, 425, 429 and 5xx are marked retryable.

Bifrost (a self-hosted gateway) and oMLX (a local MLX server for Apple Silicon) are `authType: "none"`, like LM Studio: the key comes only from `BIFROST_VIRTUAL_KEY` or `OMLX_API_KEY` (a key in the router's `apiKeys` is ignored), and with neither set the request carries a placeholder bearer. `BIFROST_BASE_URL` takes the gateway's OpenAI base (`http://gw:8080/openai`, with or without `/v1`); `OMLX_HOST` takes the server address (`http://mac-studio.local:8000`). A model's `url` outranks both.

Poolside's hosted inference (`https://inference.poolside.ai/v1`, the `poolside/` default) takes no new accounts; keys issued before still work there. To run Laguna on a self-managed deployment, set `POOLSIDE_BASE_URL` to its OpenAI base (`https://<model-hostname>/v1`, with or without `/v1`) next to `POOLSIDE_API_KEY`. A model's `url` outranks it.

oMLX also serves `/v1/embeddings`, but it is not a memory embedding provider here: the embedding catalog needs a fixed table of model ids and vector widths, and oMLX serves whatever models its directory holds.

## Builtin tool names

The `shell` builtin is opt-in: pass `builtinTools: ["shell"]` to declare it (`Agent.create({ ..., builtinTools: ["shell"], local: { sandboxOptions: { enabled: true } } })`). Without it a local agent has no shell. It runs on the host, unsandboxed unless `local.sandboxOptions.enabled` is true, and with no approval unless a permission plugin is installed. `withheldBuiltinTools` wins when both name `shell`, and delegated subagents inherit the parent's opt-in.

`BUILTIN_TOOL_NAMES` (`"shell"`, `"memory_search"`, `"memory_get"`) lists the tools the SDK declares itself; these are the names `withheldBuiltinTools` accepts and a custom tool may not claim. `isBuiltinToolName(name)` tests one, so an app that takes tool names from configuration can refuse a collision at load time. Withholding a builtin via `withheldBuiltinTools` releases its name, so a custom tool may then use it.

`checkToolName(name, { withheldBuiltins })` applies the SDK's tool-name rules without throwing and returns `{ ok: true }` or `{ ok: false, code, message }`, where `code` is `tool_missing_name`, `tool_invalid_name` or `tool_reserved_name` (`ToolNameProblem`). A framework that compiles tools from configuration can reject a bad name with its own error before it constructs an `Agent`; `Agent.create` throws a `ConfigurationError` with the same code. Duplicate names are only detected across the whole tool list, by `Agent.create`.

## Plugins

`listWorkspacePlugins(cwd, { compatSources })` lists the plugins an agent opened on `cwd` would load
(name, folder, manifest path and format), using the same discovery and manifest code as the runtime
and without running plugin code. It reads the project's `.loopzero/plugins` plus the plugin roots of
the declared `compatSources`, never `~/.loopzero/plugins`.

```ts
import { listWorkspacePlugins } from "loopzero-sdk";

const plugins = await listWorkspacePlugins(process.cwd(), { compatSources: ["claude-code"] });
```

### Install and trust a workspace plugin

The SDK imports a workspace plugin's `entry` only when the folder's realpath is listed in
`~/.loopzero/plugins/trusted-workspace-plugins.json`. Use these functions instead of editing that file:

```ts
import { installWorkspacePlugin, parsePluginManifest, trustWorkspacePlugin } from "loopzero-sdk";

// Validate PLUGIN.md (name, relative entry, version defaulting to 0.0.0), copy the folder to
// <workspace>/.loopzero/plugins/<name>/ and trust the copy.
const manifest = await installWorkspacePlugin({ source: "./echo-plugin", workspace: process.cwd() });
// An existing destination is refused unless `replace: true`; the new copy is staged and renamed.

await trustWorkspacePlugin("/path/to/plugin-folder"); // idempotent, atomic write, mode 0600
await untrustWorkspacePlugin("/path/to/plugin-folder"); // true when an entry was removed
```

`parsePluginManifest(text)` throws `PluginManifestError` for a bad name or an entry that leaves the
plugin folder; an entry that is missing, not a file, or a symlink out of the source is refused at
install. A trust record that exists but cannot be parsed makes these calls throw `TrustRecordError`
naming the file, and it is never overwritten.

A `"general"` plugin registers hooks through `ctx.on`. The handler is typed by hook name, so the
context needs no cast and a `pre_tool_call` veto is checked (`block` is the literal `true`):

```ts
import { Plugin } from "loopzero-sdk";

const guard = Plugin.create({
  kind: "general",
  name: "guard",
  version: "1.0.0",
  register(ctx) {
    // `c` is inferred as `PreToolCallContext`.
    ctx.on("pre_tool_call", (c) =>
      c.name === "Bash" ? { block: true, message: "Bash is disabled here." } : undefined,
    );
    // Transform hooks get the chained value first, then their context.
    ctx.on("transform_llm_output", (text, c) => `${String(text)} [${c.runId}]`);
  },
});
```

`HookContextMap`, `HookResultMap`, `TypedHookHandler` and `GeneralPlugin` are exported for plugin
authors; handlers typed as `HookHandler` keep compiling.

A `pre_tool_call` plugin sees which conversation the run belongs to in `ctx.conversation`, a
`ConversationRef` (`platform`, `channelId`, `sessionKey`) the caller declares with
`Agent.create({ conversation })` or `agent.send(prompt, { conversation })`; the send value wins. The
key is absent when none was declared. It is threaded on the local runtime.

## Guarding tools that run outside the agent loop

A tool called from a code-mode script, an MCP endpoint or a relay skips the agent's `pre_tool_call`
plugins. `guardTools` wraps each tool so its handler runs the plugin chain first; a veto rejects
with `ToolCallBlockedError` (`toolName`, `pluginMessage`) and the handler is not called.
`runPreToolCall(plugins, ctx)` runs the same chain for one call and returns the first
`{ block: true, message }` decision, or `undefined`.

```ts
import { guardTools, runPreToolCall } from "loopzero-sdk";

const safe = guardTools(tools, plugins, { agentId: "my-agent", permissionMode: "default" });
const decision = await runPreToolCall(plugins, { name, args, agentId, runId });
```

A plugin handler that throws is not turned into a veto: the exception propagates, as it does in the
agent loop. `guardTools` passes no `conversation`; use `runPreToolCall` to supply one.

## Tool-result guard and `sendDefaults`

`SendOptions.toolResultGuard` (`{ delimit, redactPii }`) wraps or redacts tool output before the model sees it, and `SendOptions.pruneToolResults` stubs results older than `olderThanRounds` rounds. Both are read per send, so a missed call site runs unguarded. Set them once on the agent instead:

```ts
const agent = await Agent.create({
  model: "anthropic/claude-sonnet-4-6",
  local: { cwd: process.cwd() },
  sendDefaults: {
    toolResultGuard: { delimit: true }, // tool output arrives inside <untrusted-tool-output>
    pruneToolResults: { olderThanRounds: 3 },
  },
});

await agent.send("summarise the page"); // guarded
await agent.send("raw", { toolResultGuard: { redactPii: true } }); // this call's guard replaces the default
```

`sendDefaults` accepts `toolResultGuard`, `pruneToolResults` and `perToolTimeoutMs`, applies to local agents, and also covers `fork()`, `generate()`, `runUntil()` and the `*ToCompletion` helpers. It merges per key: a key the send passes wins. Passing a key as `undefined` explicitly does **not** remove the default. An invalid `pruneToolResults` fails at `Agent.create` (and `Agent.resume`) with `ConfigurationError` code `invalid_prune_tool_results`. The defaults are persisted, so a disk-backed `Agent.resume` keeps them.

## Pinned `AgentFactory` options

`AgentFactory.create({ defaults, pinned })` builds every agent from `defaults`, then the per-session overrides, then `pinned`. An override cannot change a pinned key. `local`, `memory`, `cloud` and `sendDefaults` merge key by key with pinned keys winning; `withheldBuiltinTools` is a union, so an override can withhold more tools, never fewer. A config that mixes `defaults`/`pinned` with other top-level `AgentOptions` keys throws `ConfigurationError`. Per-send options can still override `sendDefaults` at send time.

```ts
const factory = AgentFactory.create({
  defaults: { model: { id: "anthropic/claude-sonnet-4-6" } },
  pinned: {
    withheldBuiltinTools: ["shell"],
    memory: { enabled: false },
    local: { hooks: approvalGate },
    sendDefaults: { toolResultGuard: guard },
  },
});
// cwd is kept; hooks, memory and shell stay pinned.
const agent = await factory.forSession("s1", { local: { cwd }, memory: { enabled: true } });
```

## Explain skills

`explainSkills` from `loopzero-sdk/skills` reports what an agent would see, from the same walk the
agent runs:

```ts
import { explainSkills } from "loopzero-sdk/skills";

const report = await explainSkills({
  cwd: process.cwd(),
  settingSources: ["project"],
  compatSources: ["claude-code"],
  skills: { enabled: ["a", "ghost"] },
});
// report.roots, report.loaded, report.invalid, report.shadowed,
// report.enabledButMissing, report.disabled
```

`settingSources` defaults as in `Agent.create`: without `"project"` (or `"all"`) only `bundledDirs`
and inline skills are read. A `SkillsResolver` function is not accepted.

## Skill search

With many skills, listing all of them in the `<skills>` block costs prompt space on every request. Set `skills.search` and the block lists only the skills you name in `alwaysListed`, plus one line saying how many more are installed. The run gets two tools over the same skills: `skill_search` finds skills by the words of a query, and `skill_read` loads one skill's instructions and references.

```ts
const agent = await Agent.create({
  model: { id: "openai/gpt-4o-mini" },
  local: { cwd, settingSources: ["project"] },
  skills: { search: { threshold: 20, alwaysListed: ["deploy"], maxResults: 5 } },
});
```

- `mode: "auto"` (the default) switches to search only when more than `threshold` skills (default 20) are visible to the model. `mode: "always"` switches whenever at least one skill is installed.
- Search covers the skills the block would have listed: `enabled`, `disable-model-invocation` and `requires-bins` apply to it the same way.
- A tool named `skill_search` or `skill_read` that you pass in `tools` is kept, and the SDK does not add its own.
- A malformed setting makes `Agent.create` throw a `ConfigurationError` with code `skill_search_invalid`; a `SkillsResolver` that returns one fails the send with the same code. A cloud agent rejects the option with `cloud_on_demand_catalog_rejected`.

To build the tools yourself, use `SkillSearchTool.create(skills, { maxResults })` next to `SkillReadTool.create(skills)`. `searchSkills(skills, query, { limit })` from `loopzero-sdk/skills` runs the same ranking: words in the name, the description and the category.

## Schedule with cron

```typescript
import { Cron } from "loopzero-sdk";

await Cron.create({
  cron: "0 9 * * *",
  timezone: "America/Sao_Paulo",
  message: "Summarize yesterday's commits",
  agent: {
    apiKey: process.env.LOOPZERO_API_KEY!,
    model: { id: "openai/gpt-4o-mini" },
    local: { cwd: process.cwd() },
  },
});

await Cron.start();   // required for local jobs to fire
```

To reject a bad schedule when you read config, call the synchronous validators from `loopzero-sdk/cron`. They apply the same rules as `Cron.create`:

```typescript
import { validateCron, validateCronTimezone } from "loopzero-sdk/cron";

validateCron("0 9 * * 1-5");             // ok
validateCron("61 * * * *");              // throws ConfigurationError (code "invalid_cron")
validateCronTimezone("America/Sao_Paulo"); // ok; "Mars/Base" throws "invalid_timezone"
```

Two runtimes: **local** (in-process scheduler — fires while the host process is alive) and **cloud** (LoopScale PaaS schedules server-side). See the exported `Cron` types for the full contract.

## Hook allowlists

Command hooks run shell commands, so an owner may want to approve each one. `listProjectHooks` returns every hook the agent would load for a directory (the same files, grouped by event, and 30 s timeout default as the runtime), `hookFingerprint` is the stable hex sha256 of `sourceEvent\ncommand\ntimeoutMs`, and `fingerprintHookGate` approves only listed fingerprints (an empty list refuses every hook; a malformed item throws `hook_fingerprint_invalid`).

```ts
import { fingerprintHookGate, listProjectHooks } from "loopzero-sdk";

const hooks = await listProjectHooks(cwd, { compatSources });
for (const h of hooks) console.log(h.event, h.sourcePath, h.fingerprint);

const gate = fingerprintHookGate(hooks.filter(isApprovedByOwner).map((h) => h.fingerprint));
// pass `gate` as the agent's hook approval gate
```

## Bounded subprocesses

```ts
import { runBounded } from "loopzero-sdk/process";

const r = await runBounded({ command: "sh", args: ["-c", "make test"], cwd: process.cwd(), timeoutMs: 60_000 });
if (r.timedOut) console.error("timed out");
if (r.truncated.stdout) console.error("stdout was cut at maxOutputBytes");
```

`runBounded` spawns the child in its own process group (POSIX) and sends `SIGKILL` to the whole group on timeout or when `signal` aborts, so pipelines and background jobs die with it. Each of stdout and stderr is capped at `maxOutputBytes` (default 5 MiB) and `truncated` says which was cut. `timeoutMs <= 0` throws `ConfigurationError`. On Windows process groups do not apply: only the child itself is killed. The `shell` tool and command hooks use this runner; a truncated stream gets a trailing `[output truncated]` note.

## `loopzero-sdk/sandbox`: DockerSandbox options

```ts
import { DockerSandbox, defaultDockerRunner } from "loopzero-sdk/sandbox";

const sandbox = new DockerSandbox({
  workDir: "/srv/ws",
  readOnlyWorkspace: true, // mounts the workspace `:ro` (default false, `:rw`)
  labels: { "loopclaw.session": "s1" }, // `--label k=v` on every container
  runner: defaultDockerRunner("docker"), // the default runner, to wrap in a custom one
});
```

`readOnlyWorkspace: true` changes only the workspace mount; the root filesystem is already read-only with a `/tmp` tmpfs. Because the workspace is then not writable, `uploadFile` fails. Label keys must match `[a-z0-9]([a-z0-9._-]*[a-z0-9])?` and values must not contain newlines; otherwise the constructor throws `ConfigurationError` with code `invalid_docker_label`.

### Keeping and cleaning containers

By default every container is removed on exit (`--rm`). With `keepLast: { key }` the sandbox runs without `--rm`, labels the container `loopzero.sandbox.keep=<key>`, and after each command removes earlier exited containers with the same key, so the last one stays for `docker inspect`. A failed cleanup is written to the diagnostics channel (`setDiagnosticsSink`); the command's result is unchanged. The label name is reserved and cannot be set in `labels`.

```ts
import { listSandboxContainers, removeSandboxContainers } from "loopzero-sdk/sandbox";

const sandbox = new DockerSandbox({ labels: { app: "x" }, keepLast: { key: "s1" } });
const found = await listSandboxContainers({ app: "x" }); // [{ id, name, state, image, labels }]
const { removed, skippedRunning } = await removeSandboxContainers({ app: "x" });
// a running container is skipped unless `includeRunning: true` (then `docker rm -f`)
```

Both helpers require at least one label (an empty set would match every container on the host) and take `{ runner }` and default to `defaultDockerRunner()`. A docker command that fails or times out rejects with `SandboxDockerError` (`subcommand`, `exitCode`, `stderr`). Docker renders labels as `k=v,k=v`, so a label value that itself contains a comma followed by `word=` is parsed ambiguously.

## `loopzero-sdk/sandbox`: network allowlist for `LinuxSandbox`

`network` on `LinuxSandbox` and `createSandboxBackend` is `false` (no network), `true` (the host network) or `{ allow }`: only the listed destinations.

```ts
import { createSandboxBackend } from "loopzero-sdk/sandbox";

const sandbox = createSandboxBackend({
  mode: "workspace-write",
  network: { allow: [{ host: "registry.npmjs.org" }, { host: "*.github.com", ports: [443] }] },
});
sandbox.networkPolicy; // { mode: "allowlist", allow: ["registry.npmjs.org", "*.github.com"] }
await sandbox.dispose(); // closes the proxy
```

How it works: the command keeps an empty network namespace (loopback only). A forwarder, run with the Node binary the host already runs, listens on `127.0.0.1:3128` inside the namespace and pipes to a host-side proxy over a Unix socket (bound read-only into the sandbox). `HTTP_PROXY`, `HTTPS_PROXY`, `http_proxy`, `https_proxy` and an empty `NO_PROXY` are set. The proxy handles `CONNECT host:port` and absolute-URI `http://` requests; a host matching no rule, or a port not in `ports` (default `[80, 443]`), gets `403`. `*.example.com` matches subdomains, not `example.com`; IP literals must be listed exactly. The proxy resolves names itself after the rule check, connects to the address it validated, and refuses a name that resolves to a loopback, private, link-local or otherwise non-public address unless that address is also listed.

What it blocks: a process that ignores the proxy variables and opens its own socket has no route out, and raw TCP, SSH git remotes and other non-HTTP protocols stay blocked. What it does not do: HTTPS is tunnelled without inspection, so the proxy sees the host and port but not the traffic, and an allowed host can receive anything the command sends it. Under an allowlist the seccomp network-syscall filter is not installed (the command must open a socket to the forwarder); the namespace is what blocks egress.

Bubblewrap is required. Without it, or under `danger-full-access`, `network: { allow }` throws `SandboxNotAvailableError` rather than falling back to an unconfined `LocalSandbox`. `startEgressProxy({ allow })` is exported for use on its own and returns `{ socketPath, denied, close() }`. `DockerSandbox`, `E2BSandbox` and macOS are not covered.

### Credential rules: the sandbox holds a placeholder, the proxy adds the secret

A command that calls an API needs a credential, and one in its environment or files is readable by a prompt-injected `env` or `cat`. A `CredentialRule` keeps the real value on the host:

```ts
new LinuxSandbox(config, {
  mode: "workspace-write",
  network: {
    allow: [{ host: "api.github.com" }],
    credentials: [{
      host: "api.github.com",
      header: "authorization",
      value: () => `Bearer ${process.env.GITHUB_TOKEN}`, // read on the host, per request
      placeholder: "LOOPZERO_PLACEHOLDER_GITHUB",
      envVar: "GITHUB_TOKEN",                            // the sandbox sees the placeholder
    }],
  },
});
```

The proxy replaces `placeholder` in `header` with `value()` and sets the header when it is absent. A rule whose `host` no `EgressRule` allows throws `ConfigurationError` (`credential_host_not_allowed`). A placeholder sent to any other host (or over plain HTTP) is refused with `403` and recorded in `denied` with `reason: "credential_misroute"`; neither the real value nor an error from `value()` is logged or returned.

To see the headers, HTTPS to a credential host is **terminated at the proxy**: it presents a certificate from a per-proxy CA generated in memory at start (the key is never written to disk and is dropped on `close()`), and opens its own verified TLS connection upstream. The sandbox trusts that CA through `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE` and `GIT_SSL_CAINFO`, pointing at a read-only bundle of the system roots plus the proxy CA. Other hosts keep the plain `CONNECT` tunnel.

Limits: a client that pins certificates or ignores those variables cannot connect to a credential host. A placeholder is not a secret, so a command can copy it, and for a host reached through an opaque `CONNECT` tunnel the proxy cannot see a placeholder sent in its headers. The placeholder is replaced in one header only, not in bodies or URLs. A service that echoes the injected credential back returns it to the command. Credentials in files (`~/.npmrc`, SSH keys) and SSH remotes are not covered, and neither are the Docker and E2B backends.

## `loopzero-sdk/sandbox`: binary files and live output from a hosted sandbox

`readFile` runs `cat` and returns text cut at `maxOutputBytes`, so a video or an image does not come back whole. `HostedSandbox.readFileBytes(path, { maxBytes })` asks the provider's driver for the bytes instead:

```ts
const film = await sandbox.readFileBytes("out/film.mp4", { maxBytes: 200 * 1024 * 1024 });
```

A relative path is read from `workDir`. `maxBytes` defaults to 512 MiB, and a larger file throws `SandboxFileTooLargeError` (`sandbox_file_too_large`, with `path`, `maxBytes` and `sizeBytes`). A driver without `read` throws `SandboxNotSupportedError` (`sandbox_not_supported`) and runs nothing in its place.

When the driver has `runStreaming`, `HostedSandbox` has `executeStreaming`: `onStdoutLine` gets each line while the command runs, and the result is the same as `execute`. Aborting `signal` stops the command and answers with the output so far. Without `runStreaming`, `executeStreaming` is `undefined`.

A driver adds them with two optional members, `read(instance, path)` and `runStreaming(instance, command, { cwd, env, timeoutMs, onStdout, signal })`. `loopzero-sandbox-modal` has both.

## `loopzero-sdk/persistence`: single instance lock

`acquireInstanceLock(dir, { path? })` takes `<dir>.instance.lock` for the life of the process, so two processes never run against the same state directory. A second holder rejects with `InstanceLockedError` (`lockPath`, `holderPid`); the message names the lock and the pid, and says to stop that process or remove the lock if the pid is not running. A lock left by a pid that is no longer running is taken over, and only one of several contenders wins a given stale lock. `release()` removes the lock only while this holder still owns it, and is idempotent.

```ts
import { acquireInstanceLock } from "loopzero-sdk/persistence";

const lock = await acquireInstanceLock(stateDir);

// on application shutdown, await the release before the process exits
process.once("SIGTERM", async () => {
  await lock.release();
  process.exit(0);
});
```

Limit: liveness is `kill(pid, 0)`, so every process contending for the lock must share one pid namespace (not containers or hosts sharing a volume). The lock needs a filesystem with hard links; without one the call rejects with `InstanceLockedError`.

## Permission floor

The permission floor (protected paths such as `.claude/`, `.git/hooks`, shell rc files, and destructive commands against the working directory or its parents) applies with or without `PermissionPlugin`, in every permission mode. The agent loop checks it for every tool call before plugins and file hooks, against the agent's workspace cwd. A refused call returns exit code 126 and emits `permission_denied` with `source: "floor"`. Reads are not gated.

## Defer a tool call for approval

A permission gate can hand a call to a person instead of waiting on a live Promise. Return `defer` from `canUseTool` (or `{ defer: true, reason }` from a `pre_tool_call` handler, which also receives `toolUseId`):

```ts
const plugin = createPermissionPlugin(engine, {
  canUseTool: () => ({ behavior: "defer", reason: "needs a person" }),
});
const result = await (await agent.send("deploy")).wait();
if (result.status === "deferred") {
  for (const call of result.deferredToolCalls ?? []) {
    // { toolUseId, toolName, input, deferredAt, reason, schemaVersion: 1 }
  }
}
```

The deferred call is not dispatched, the other calls of the step finish, and the transcript ends on the unanswered `tool_use`. The run releases the session, so the process can exit.

### Resume after a restart

Restore the agent (`Agent.resume(agentId, options)`, passing the plugins and tools again) and answer every pending call with `toolDecisions`, exactly one per `toolUseId`. The pending calls are read from the stored transcript; the `message` is ignored.

```ts
const agent = await Agent.resume(agentId, { plugins: [plugin], tools });
const run = await agent.send("", {
  toolDecisions: [{ toolUseId: "call_1", behavior: "allow" }], // or { behavior: "deny", message }
});
await run.wait(); // the model continues with the results
```

`allow` dispatches the stored call after the permission rules, floors and hooks run again on its input: an approval answers an `ask` and never overrides a current `deny`, a permission floor or another plugin's veto (the call then gets an error result). `deny` writes an error result with your `message` and runs nothing. An unknown or repeated `toolUseId`, a missing decision, nothing pending, or a stored call with an unsupported `schemaVersion` rejects with `ConfigurationError` (`tool_decision_unknown`, `tool_decision_duplicate`, `tool_decision_missing`, `no_deferred_tool_calls`, `deferred_schema_unsupported`) and leaves the session unchanged. A normal send while calls are pending abandons them; the unanswered calls are left out of the history so the session is not blocked. Local runtime only.

## `loopzero-sdk/server/auth`: sign-in with Web `Request` / `Response`

`Auth.create({ session, providers, onSignIn })` also drives a sign-in for apps that handle Web requests. The SDK writes, reads and clears the encrypted OAuth transaction cookie (`__Host-loopzero_oauth_tx`, HttpOnly, Secure, SameSite=Lax, Max-Age 600); the app writes no cookie code.

```ts
// GET /auth/google: 302 to the provider, with the transaction cookie set
export const start = (request: Request) =>
  auth.startSignInWeb("google", request, { returnTo: "/dashboard" });

// GET /auth/google/callback
export async function callback(request: Request) {
  const headers = new Headers();
  const { returnTo } = await auth.finishSignInWeb("google", request, headers);
  headers.set("Location", returnTo ?? "/");
  return new Response(null, { status: 302, headers });
}
```

`finishSignInWeb` checks the provider error and `state` (constant time), calls the provider with the `Request`, runs `onSignIn`, then appends the session cookie and a clearing transaction cookie to `headers`. It rejects with `AuthCancelledError` (`access_denied`) or `AuthCallbackError` (`oauth_provider_error`, `oauth_transaction_expired`, `oauth_state_mismatch`). The provider's `handleCallback` must accept a `Request`. The session manager needs `createSessionWeb(headers, data)`, which must issue a fresh session; without it `finishSignInWeb` rejects with `AuthConfigError` (`session_web_unsupported`). The Node methods (`startSignIn`, `finishSignIn`) are unchanged. `writeTransactionCookie`, `readTransactionCookie` (`null` when absent, expired or not decryptable) and `clearTransactionCookie` are exported for custom flows.

## `loopzero-sdk/auth`: choosing a provider credential

`resolveProviderCredential({ env, model?, store?, providers?, pinnedEnvVar? })` returns
`{ provider, apiKey, origin, baseUrl }`. Rules, in order:

1. `pinnedEnvVar` set: that variable is used; empty or missing throws `pinned_credential_missing`.
2. The model names a provider (`openai/gpt-4o-mini`): that provider's credential (env, then `store`) is used. None throws `model_provider_without_credential` and never falls back to another provider.
3. A bare model id or no model: the first candidate by `priority` with a credential. None throws `no_provider_credential`, listing the variables checked.
4. A key whose prefix names a different vendor than the provider it was found for throws `credential_provider_mismatch`.

`DEFAULT_PROVIDER_CANDIDATES` is the one default order: `openrouter` (`OPENROUTER_API_KEY`), `anthropic` (`ANTHROPIC_API_KEY`), `openai` (`OPENAI_API_KEY`). It matches the chain `loopzero-agents` already uses. Errors are `ProviderCredentialError`; messages name variables, never values.

## `loopzero-sdk/persistence`: listing projects

`listSessions(cwd)` lists one project's sessions. `listProjects({ baseDir?, idScanBytes? })` lists every `projects/<encoded>/` folder under `baseDir` (default: the transcript root, which honours `LOOPZERO_HOME`) and says which working directory each belongs to. The folder name cannot be inverted (`/a-b` and `/a/b` encode the same), so the `cwd` is read from a transcript record, from the first `idScanBytes` (default 65536, must be a positive integer) of each `.jsonl` file.

```ts
import { listProjects } from "loopzero-sdk/persistence";

for (const p of await listProjects()) {
  // p.encoded, p.cwd, p.cwdSource ("transcript" | "unavailable"), p.cwdConflict, p.sessionCount, p.modifiedAt
}
```

When no `cwd` could be read (an empty transcript, say) `cwdSource` is `"unavailable"` and `cwd` is absent. When transcripts in one folder name different cwds, `cwd` comes from the newest and `cwdConflict` is `true`. An absent `projects/` directory gives `[]`. The call only reads. `SessionListing` also carries `cwd`, from the same bounded scan.


## `loopzero-sdk/persistence`: owner-only directories and synchronous atomic writes

`ensureSecureDir(filePath)` makes the parent directory of `filePath` owner-only: it creates a missing one as `0700`, and if an existing one is writable by group or other it chmods it to `0700` and checks again. It throws `InsecureDirectoryError` (code `insecure_directory`, the directory in the message) when the repair does not hold. It does nothing on Windows.

`atomicWriteJsonSync(filePath, data, options?)` is the synchronous twin of `atomicWriteJson`: same temp-file naming, same mode reassertion, same cleanup on failure, and a `TypeError` for `undefined` or circular data. `atomicWriteJson` and `atomicWriteJsonSync` both take `dirMode`, the mode for the parent directory when it has to be created (filtered by the `umask`; an existing directory is left as it is, so call `ensureSecureDir` to repair one).

```ts
import { atomicWriteJsonSync, ensureSecureDir } from "loopzero-sdk/persistence";

ensureSecureDir(jobsPath);
atomicWriteJsonSync(jobsPath, jobs, { mode: 0o600 });
```

## `loopzero-sdk/persistence`: named profiles

`resolveProfile(name, { profilesRoot?, appDirectories? })` maps a profile name to `<profilesRoot>/<name>` (default `getProfilesRoot()`, `~/.loopzero/profiles`) and returns `directory`, `directories` and `env` (`LOOPZERO_HOME` and `LOOPZERO_AUTH_HOME` set to the profile directory, plus one entry per `appDirectories` item, joined under the profile). Names must match `^[a-z0-9][a-z0-9-]{0,15}$`, otherwise `ConfigurationError` code `profile_name_invalid` (the name is not echoed). App directory values must be relative and free of `..`. It touches no disk.

`applyProfile(profile, env)` throws `ProfileConflictError` (`variables`: names only, never values) when any variable the profile owns is already set to a non-blank value in `env`. It then creates each directory at 0700, tightens an existing one to 0700 without reading or removing its contents, and only then writes the overrides into `env`. A filesystem failure throws `ConfigurationError` code `profile_directory_failed` naming the path and errno code and leaves `env` unchanged (directories made before the failure remain).

```ts
import { applyProfile, resolveProfile } from "loopzero-sdk/persistence";

const profile = resolveProfile("work", { appDirectories: { APP_WORKSPACE: "workspace" } });
await applyProfile(profile, process.env);
```

## `loopzero-sdk/context`

`runDiscovery` finds context files (`AGENTS.md`, `CLAUDE.md`, ...) and inlines their `@path` imports.

- **List patterns.** A `DiscoverySpec` with `scope: "cwd-only"` or `"git-root-walk"` may set `pattern: ["LOOPZERO.md", "AGENTS.md", "CLAUDE.md"]`. Each directory contributes only the first name that exists. A list on a `"globbed"` spec throws `ConfigurationError` naming the spec id.
- **`wrapImport(name, content)`.** Wraps each inlined `@import` at every depth, e.g. `(n, c) => \`--- import: ${n} ---\n${c}\n--- end import ---\``. Refusal and not-found placeholders are never wrapped. Default: content unchanged.
- **Already loaded.** A file discovery emits is not inlined again by an import; the import line becomes `[@import already loaded: <path>]`.
- **Frontmatter.** `splitFrontmatter(raw)` returns `{ yaml, body }` for a file with `---` frontmatter (CRLF-safe; the closing fence may be the last line; `yaml` is `undefined` with no opening fence; an unclosed fence throws `ConfigurationError` code `frontmatter_unterminated`). `parseFrontmatterYaml(yaml)` parses the `key: value` subset (strings, numbers, booleans, lists) and throws code `frontmatter_invalid` naming the line.

## `loopzero-sdk/a2a`: reaching agents in other processes

`MessageBus` routes in-process. Pass an `A2ATransport` to let `send` reach peers elsewhere:

```ts
import { MessageBus, inMemoryTransport } from "loopzero-sdk/a2a";

const transport = inMemoryTransport(); // shared object, for tests and same-process use
const a = new MessageBus({ transport });
const b = new MessageBus({ transport });
b.register("worker", (m) => console.log(m.payload));
await a.send("boss", "worker", { type: "job", payload: 1 }); // no local handler: goes to transport.send
await b.pump(); // polls for every locally registered agent, delivers in order, returns 1
```

- A local handler always wins; the transport is used only when there is none. Without a transport an unknown peer still rejects with `A2APeerNotRegisteredError`.
- `request` stays local only. With a transport and no local handler it rejects with `A2ARemoteRequestUnsupportedError` (`a2a_remote_request_unsupported`).
- `pump()` is not automatic: call it when you want waiting messages delivered. A handler failure is reported on diagnostics and does not stop the others.
- `from` is self-asserted. The transport does not authenticate it; that is the job of a sealed transport.

### HTTP store-and-forward mailbox

For peers that are offline or behind NAT, serve a mailbox from any fetch-style server and point `httpMailboxTransport` at it:

```ts
import { MessageBus, createHttpMailboxHandler, httpMailboxTransport } from "loopzero-sdk/a2a";

// server: handles POST <prefix>/put and POST <prefix>/take
const handler = createHttpMailboxHandler({ token: process.env.MAILBOX_TOKEN!, persistPath: "./mailbox.json" });

// client
const bus = new MessageBus({
  transport: httpMailboxTransport({ baseUrl: "https://host.example/mailbox", token: process.env.MAILBOX_TOKEN! }),
});
```

- Defaults: 100 messages per recipient (a full queue answers 507), 256 KiB body cap (413). Non-POST answers 405 with `allow: POST`; a wrong token answers 401 before the body is read. The token is compared in constant time.
- `persistPath` writes atomically with mode 0600. A file that fails its shape check is refused at start with `A2AMailboxError` and never overwritten. Handlers sharing one file are not coordinated.
- `baseUrl` must be `https:`, or `http:` on `localhost`, `127.0.0.1` or `[::1]`; otherwise `ConfigurationError` (`a2a_mailbox_insecure_url`). A non-2xx answer rejects with `A2AMailboxError` carrying `status`.
- **Shared-token limit:** one token guards the whole mailbox. Any holder can `take` any recipient's queue, draining other peers' messages, and `from` is self-asserted. Share the token only between peers that trust each other.

### Sealed transport: encrypted, sender-authenticated messages

`sealedTransport(inner, { identity, trustedPeers, sequences? })` wraps any `A2ATransport` (in-memory, HTTP mailbox) so a relay or mailbox sees only public keys, a sequence number and ciphertext.

```ts
import { generateA2AIdentity, jsonSequenceStore, MessageBus, sealedTransport } from "loopzero-sdk/a2a";

const me = generateA2AIdentity(); // base64url raw X25519 keys; share only publicKey
const transport = sealedTransport(inner, {
  identity: me,
  trustedPeers: new Map([["bob", bobPublicKey]]), // name -> public key, distributed out of band
  sequences: jsonSequenceStore("./a2a-seq.json"), // atomic write, mode 0600
});
const bus = new MessageBus({ transport });
await bus.send("me", "bob", { type: "note", payload: "hi" }); // `to` is the trusted NAME
```

- Envelope: ephemeral and static X25519, HKDF-SHA256 (info binds version `loopzero-a2a-v1`, sender, recipient and ephemeral keys), AES-256-GCM with a random 12-byte nonce; the AAD binds the same values and the sequence number.
- Trust model: only peers in `trustedPeers` can be sent to or received from. On receipt `from` is the trusted name for the verified sender key, not a claim. Sending to an unknown name rejects with `A2AUntrustedPeerError` (`a2a_untrusted_peer`).
- Dropped messages (malformed, `wrong_recipient`, `untrusted_peer`, `authentication_failed`, `replay`) never reach a handler; the reason is reported on diagnostics, never the plaintext.
- Sequence numbers must rise: a replay, or an older message arriving after a newer one, is dropped. Keep the store across restarts (`jsonSequenceStore`); the default `memorySequenceStore` forgets them. Processes sharing one JSON file are not coordinated.
- One identity is one agent: every poll reads the queue addressed to the identity's public key. Key distribution is yours. There is no forward secrecy: a leaked recipient private key exposes the messages sealed to it.

## Evals: scoring tool calls

A scorer is `(output, expected?, context?)`. The runner passes a `ScoreContext` as the third argument:
`{ input, metadata?, toolCalls }`, where `toolCalls` is every tool call the run made, in call order, as
`{ name, input, output?, isError }`. Two-argument scorers keep working unchanged.

```ts
import { Eval, Scorers } from "loopzero-sdk/eval";

Eval.create({
  name: "tools",
  dataset: [
    {
      input: "Find the file and read it",
      expected: {
        toolCalls: [{ name: "search", input: { q: "readme" } }, { name: "read" }],
        trajectory: ["search", "read"],
      },
    },
  ],
  scorers: [Scorers.toolCallAccuracy(), Scorers.trajectory()],
  agent: { /* AgentOptions */ },
});
```

- `Scorers.toolCallAccuracy({ matchInput?, allowExtra? })` scores the fraction of expected calls that
  happened. `expected` is `{ toolCalls: [{ name, input? }] }`, or `metadata.expectedToolCalls`.
  `matchInput` is `"subset"` (default), `"exact"` or `"ignore"`. With `allowExtra: false`, an unexpected
  call scores 0 with reason `unexpected_tool_call:<name>`.
- `Scorers.trajectory({ order? })` scores 1 or 0 on `expected.trajectory` (tool names). `order` is
  `"subsequence"` (default), `"strict"` or `"any"`; the reason names the first divergent position.
- A missing or malformed expected value scores 0 with reason `expected_tool_calls_missing` or
  `expected_trajectory_missing`. Both scorers are deterministic and make no network calls.

### Conversations of several messages

A row can hold the messages that follow `input`. The runner sends them in order to the same agent, and
the last reply is the row's output:

```ts
Eval.create({
  name: "refund-policy",
  dataset: [{ input: "Are refunds free?", followUps: ["And after 30 days?", "So what do I pay?"] }],
  scorers: [Scorers.judgedConversation({ ...judge, criteria: "Never contradicts an earlier answer." })],
  agent: { /* AgentOptions */ },
});
```

Scorers find every message in `context.conversation`, and the row keeps it in `conversation`. A message
that fails ends the row with that error. `itemTimeoutMs` covers the whole conversation.

### Judge scorers

These judge scorers take the same `model`, `apiKey` and `providers` as `Scorers.llmJudge`. Use a key
other than the evaluated agent's, so a model does not judge its own output. Each row costs judge calls
that `aggregate.tokensInTotal` does not count.

- `Scorers.faithfulness({ contextKey? })` scores supported claims over total claims. The context comes
  from `metadata[contextKey ?? "context"]` (string or string[]). The reason lists unsupported claims.
  **2 judge calls per row** (extract claims, judge claims). Missing context scores 0 with
  `context_missing` and makes no call; an answer with no claims scores 1 with `no_claims` after 1 call.
- `Scorers.contextRecall({ contextKey? })` judges retrieval: how many of the claims in `expected`, the
  reference answer, the passages support. The output is not read. **2 judge calls per row.**
- `Scorers.contextPrecision({ contextKey? })` judges the ranking: the average precision of the passages,
  1 when every useful one comes first. Pass them as a list, in the order retrieval returned them.
  **1 judge call per row.**
- `Scorers.summarization({ sourceKey? })` takes the lower of faithfulness to the source and coverage of its
  key points, and gives both in the reason. The source is `metadata[sourceKey ?? "source"]`, or the row's
  `input`. **4 judge calls per row.**
- `Scorers.rubric({ items: [{ id, description, weight? }] })` scores the weighted pass ratio; the reason
  names the failed item ids. **1 judge call per row.**
- `Scorers.judgedTrajectory({ goal? })` shows the judge the input, the ordered tool calls
  (`name`, `input`, `isError`) and the output, and returns a score in [0, 1]. **1 judge call per row.**
- `Scorers.judgedConversation({ criteria })` shows the judge every message of the row and returns a score in
  [0, 1]. **1 judge call per row.**
- A judge reply that is not the expected JSON scores 0 with reason `judge_unparseable`.

### Dataset versions and experiments

`runExperiment` is an eval that a store remembers: which version of the dataset it ran on, which version
of each scorer graded it, and every row as it ends.

```ts
import { FileEvalStore, runExperiment, saveDataset, Scorers } from "loopzero-sdk/eval";

const store = new FileEvalStore(".evals");
await saveDataset(store, "support", [{ input: "How do I reset my password?", expected: "the login page" }]);

const run = await runExperiment({
  id: "nightly-42",
  name: "nightly",
  store,
  dataset: { name: "support", version: 1 }, // without `version`, the latest
  scorers: [Scorers.containsExpected()],
  agent: { /* AgentOptions */ },
});
```

- `saveDataset` gives the entries the next version number, or returns the latest version when nothing
  changed. Old versions stay, so an experiment can run again on the rows it had.
- The same `id` continues an experiment, in this process or in another one that reaches the store. Rows
  already stored are kept; the missing ones and those that ended in error run. In a queue worker, use the
  job's id: a job delivered again goes on from where it stopped. `run.complete` says whether every row is in.
- An experiment continues only with the dataset, trials and scorers it started with; anything else throws
  `experiment_mismatch`. A scorer counts as changed when its code or, for `Scorers.*`, its options change.
  Set `version` on a scorer that also depends on something outside its own code.
- `InMemoryEvalStore` keeps everything in the process, `FileEvalStore` in a directory, and
  `PostgresEvalStore` from `loopzero-storage-postgres` in a database.
- Two processes running the same id at once cost twice the calls, and the first answer to each row stands.

A scorer that throws counts as 0. `run.scoreFailures` lists each of those with its row and error, on every
eval, so a judge that was down does not read as a bad agent.

### Evals in a vitest suite

`loopzero-sdk/eval/vitest` has matchers that fail a test below a limit:

```ts
import { Eval, Scorers } from "loopzero-sdk/eval";
import { evalMatchers } from "loopzero-sdk/eval/vitest";
import { expect, it } from "vitest";

expect.extend(evalMatchers);

it("answers support questions", async () => {
  const run = await Eval.create({ /* name, dataset, scorers, agent */ }).run();
  expect(run).toMeetEvalThresholds({ minMeanScore: 0.8, perScorer: { faithfulness: 0.9 } });
});

it("scores one answer", async () => {
  await expect(answer).toScoreAtLeast(Scorers.contextRecall(judge), 0.7, {
    expected: "Refunds take five days.",
    metadata: { context: passages },
  });
});
```

Add `new EvalReporter()` to `test.reporters`, next to `"default"`, to print every score the matchers saw,
including the ones that passed. `new EvalReporter({ outputFile })` also writes them as JSON. The matcher
types need vitest 3.2 or newer.

## `AgentLike` and `RunLike`: narrow types for wrappers and test doubles

`AgentLike` (`agentId`, `send`, optional `dispose`) and `RunLike` (`status`, `stream`, `wait`, `cancel`) are the small ports `SDKAgent` and `Run` satisfy with no cast. Type a wrapper, failover decorator or test double against them instead of the full `SDKAgent`, or re-declaring a port that drifts. `RunLike.wait()` resolves the real `RunResult`, so `status` is `RunStatus` and a misspelled status such as `"completed"` fails to compile.

## Live-agent registry: `Agent.lease`

`Agent.getOrCreate` caches agents in `Agent.registry`, which disposes them on LRU, idle or explicit eviction, even mid-turn. Use `Agent.lease` for work in flight: the registry never disposes a held agent.

```ts
const lease = await Agent.lease(conversationId, options);
try {
  await lease.agent.send("hello");
} finally {
  lease.release(); // idempotent
}
```

LRU and the idle sweep skip held entries (the cache may exceed `maxAgents` until a release, which re-checks the bound). `evict(id)` and `evictAll()` drop a held entry from the cache at once and dispose it after the last release. A failed build rejects and holds nothing. `Agent.registry.leaseCount(id)` reports the holds for diagnostics.

## Session pool: `Agent.sessionPool`

One agent per conversation, built on `Agent.lease`. `reset(key)` starts the conversation afresh (next generation, new agent id) while a turn in flight finishes on the old agent, which is disposed once released. `rebuild(key)` retires the agent but keeps its id, so the next lease reopens the same transcript with fresh options. `disposeAll({ drainMs })` refuses new leases (`SessionPoolClosedError`), waits for held turns, returns the keys still running, then disposes everything. `idleMs` and `maxOpen` retire only unheld agents. Agent ids from a custom `agentId` must be unique.

```ts
const pool = Agent.sessionPool({
  open: (chatId) => ({ model: { id: "openai/gpt-4o-mini" }, local: { cwd: process.cwd() } }),
  generations: jsonGenerations("./generations.json"), // survives restarts; default is in memory
  idleMs: 15 * 60_000,
});

async function onMessage(chatId: string, text: string) {
  if (text === "/new") return pool.reset(chatId);
  const lease = await pool.lease(chatId);
  try {
    await lease.agent.send(text);
  } finally {
    lease.release();
  }
}

process.on("SIGTERM", () => void pool.disposeAll({ drainMs: 30_000 }));
```

`jsonGenerations` writes `{ version: 1, generations }` with mode 0600, one write at a time; a failed write leaves the generation unchanged, and a file it did not write throws `GenerationFileError`.

## Workflow compensation (saga rollback)

A top-level `fn` step can declare `compensate(input, output, error)`. When a later top-level step fails (after its retries), the executor calls `compensate` on every earlier completed step that declares one, in reverse completion order. Each call gets that step's own input and output and the error that failed the run.

```ts
Workflow.create({ name: "checkout" })
  .then(fn("book", bookRoom, { compensate: (_in, booking) => cancelBooking(booking) }))
  .then(fn("charge", chargeCard, { compensate: (_in, receipt) => refund(receipt) }))
  .then(fn("notify", sendEmail)) // if this throws, `charge` then `book` are compensated
  .commit();
```

- A `compensate` that throws is recorded as `"failed"` and the pass continues. The run stays `status: "failed"` with the original step error.
- `run.compensation` lists `{ stepId, status: "compensated" | "failed", error? }` in call order; it is absent when nothing was compensated.
- `Workflow.stream()` emits `step_compensated` or `step_compensation_failed` for each call.
- The failing step does not compensate itself, and a cancelled run (abort signal) does not compensate.
- Limits: `compensate` on a step nested in `parallel`, `branch`, `foreach` or `dowhile` fails with `WorkflowCompensateNotImplementedError`; `agent` steps cannot compensate; after `resume()` only steps completed since the resume are compensated; a compensation pass is not persisted across a crash.

## Crash recovery: `durability: "step"` and `listRuns()`

By default a workflow writes a snapshot only when a step calls `suspend()`. Set `persistence: { backend: "json", dir, durability: "step" }` and the run is also checkpointed before its first step and after every completed top-level step (not the children of `parallel`, `branch` or `foreach`), so its input has to be JSON. A completed run deletes its checkpoint; a failed or cancelled run keeps it. After a crash, `Workflow.resume({ workflow, runId })` continues from the step after the last checkpoint, and `workflow.listRuns()` returns `{ runId, status: "suspended" | "running", currentStepId, updatedAt }` for the snapshots the store holds for that workflow name. `durability: "step"` with `backend: "memory"` is allowed (useful in tests) but does not survive a restart. A crash between a step's side effect and its checkpoint can repeat that step, so give the side effect an idempotency key such as `ctx.runId` with the step id.

### Several workers: run leases and `recover()`

On a store with leases, `backend: "memory"` and `PostgresWorkflowSnapshotStore` from `loopzero-storage-postgres`, one worker at a time holds a `durability: "step"` run. Starting or resuming a run another worker holds throws `WorkflowAlreadyRunningError`. The worker renews its lease while the run goes on; if it stops for longer than `persistence.leaseMs` (default 30000), another worker may take the run, and whatever the first one still tries to write is refused. Its run then ends as `failed` with a `WorkflowLeaseLostError`, `ctx.signal` aborts, and no step is compensated.

```ts
const recovered = await workflow.recover(); // at boot, and again on a timer
// [{ runId, run }] for each run continued, { runId, error } for one this workflow cannot continue
```

`recover()` continues the runs whose worker died, one after another, and any number of workers may call it at once. Runs that failed or were cancelled are left alone: continue those with `Workflow.resume()`. With `backend: "json"`, or a store of your own without `leases`, the run lock is per process and `recover()` throws `ConfigurationError` (`workflow_recover_unsupported`).

## Time travel: `keepHistory`, `history()` and `rerunFrom()`

With `persistence: { backend: "json", dir, durability: "step", keepHistory: true }` every checkpoint of a run is kept (the json backend writes `{runId}/{index}-{stepId}.json`; `"memory"` keeps them in process), and a completed run keeps its history. `keepHistory` without `durability: "step"` makes `Workflow.create()` throw `ConfigurationError`.

```ts
const checkpoints = await workflow.history(runId); // [{ runId, stepId, output, state?, at }], oldest first
const forked = await workflow.rerunFrom({ runId, stepId: "s3" }); // optional: input, signal
forked.rerunOf; // { runId, stepId: "s3" }
```

`rerunFrom` starts a new run id and runs `stepId` and every step after it, with the stored output and state of the step before it as input (or `input` when given; for the first step, the original run's input). The original run's history is never modified. An unknown `runId` throws `WorkflowSnapshotNotFoundError`; a `stepId` that is not a top-level step throws `WorkflowResumeStepNotFoundError`. Re-running from a step nested in `parallel`, `branch` or `foreach` is not supported.

## Workflows on Temporal, Inngest or an engine of your own

`loopzero-workflow-temporal` and `loopzero-workflow-inngest` run a committed workflow on those engines, with the `WorkflowRun` the default engine returns. For another engine, `advanceWorkflow` runs one top-level step and hands back a JSON cursor to store:

```ts
import { advanceWorkflow, startWorkflowCursor } from "loopzero-sdk/workflow";

let at = await advanceWorkflow(workflow, startWorkflowCursor(workflow, { runId, input }));
while (at.status === "running") {
  const { sleepMs } = at.cursor;
  if (sleepMs !== undefined) await engine.sleep(sleepMs);
  at = await advanceWorkflow(workflow, at.cursor, { slept: sleepMs !== undefined });
}
// at.status is "ended" with at.run, or "suspended": store at.cursor, then
// advanceWorkflow(workflow, at.cursor, { payload })
```

A workflow whose first step is a sleep has `sleepMs` on the cursor `startWorkflowCursor` returns. The engine keeps the cursor and makes sure one caller at a time advances a run; the workflow's own `persistence` is not used. A call that throws changed nothing you hold, so calling it again with the same cursor runs the step again.

## Resuming a workflow run by id: `WorkflowSet`

When an app runs several workflows that suspend, the run id is the only token you hand out. `WorkflowSet.of([...]).resume(runId, payload)` finds the workflow that owns it:

```ts
import { WorkflowSet } from "loopzero-sdk/workflow";

const set = WorkflowSet.of([refunds, invoices]);
const { name, run } = await set.resume(runId, { approved: true });
```

A member with no snapshot for the id, or whose snapshot belongs to another workflow, is skipped. Any other error (a payload that fails validation, an I/O error) is rethrown at once and the remaining members are not tried. If no member owns the run, it throws `WorkflowSnapshotNotFoundError`. `WorkflowSet.of` throws `ConfigurationError` when two members share a name.

## `loopzero-sdk/testing`: a fake model server

`startFakeModelServer` starts a server on a free loopback port that speaks a provider's chat wire and answers with scripted text, so an agent runs end to end with no real model. It imports no test runner.

```ts
import { Agent } from "loopzero-sdk";
import { startFakeModelServer } from "loopzero-sdk/testing";

const server = await startFakeModelServer({ reply: "pong" }); // wire: "openai" (default) | "ollama"
const agent = await Agent.create({
  apiKey: "local", // any non-empty placeholder: it selects the real runtime and is never checked
  model: server.model, // { id: "lmstudio/fake-model", url } (or "ollama/..." for wire "ollama")
  local: { cwd: process.cwd() },
});
await (await agent.send("hi")).wait();
console.log(server.requests); // every request body received
await server.close();
```

Each recorded request has `model`, `stream`, `messages` and `tools`, plus `body`, the whole parsed request body, for fields such as `service_tier` or `stream_options`. `reply` may also be `(request) => string`. A body that is not JSON gets HTTP 400 and is recorded with `messages: []`, `body: {}` and an `error` string. `host` accepts loopback addresses only.

### Scripted turns: tool calls, errors and drift

`startScriptedModelServer` answers a fixed sequence of turns (`{ text }`, `{ toolCalls }`, or `{ error: { status, body?, retryAfterSeconds? } }`), one per model request. A request after the last step answers 500 and `assertConsumed()` throws `UnexpectedModelCallError` (code `unexpected_model_call`, naming the call); steps left over make it throw `UnconsumedModelStepsError` (code `unconsumed_model_steps`). `close()` never throws. `wire` is `"openai"` (default) or `"ollama"`; the ollama parser numbers tool calls itself, so a step's `id` is ignored there.

```ts
import { Agent } from "loopzero-sdk";
import { startScriptedModelServer } from "loopzero-sdk/testing";

const server = await startScriptedModelServer({
  steps: [{ toolCalls: [{ name: "add", input: { a: 1, b: 2 } }] }, { text: "3" }],
});
try {
  const agent = await Agent.create({
    apiKey: "local",
    model: server.model,
    local: { cwd: process.cwd() },
    tools: [{ name: "add", description: "Add", inputSchema: { type: "object" },
      handler: (i) => String(Number(i.a) + Number(i.b)) }],
  });
  await (await agent.send("1 + 2?")).wait();
  console.log(server.requests[1]); // carries the tool result "3"
  server.assertConsumed(); // fails if the loop made more or fewer calls
} finally {
  await server.close();
}
```

## Experimental exports

Every export is stable unless its declaration carries `@experimental`; experimental names may change in any release. The list below is checked against the committed surface baseline (`tools/api-surface/sdk.json`).

### `loopzero-sdk/a2a`

- `A2AIdentity`
- `A2AIdentityFileError`
- `A2AUntrustedPeerError`
- `SealedDropReason`
- `SealedMailboxToolsOptions`
- `JsonIdentityStoreOptions`
- `SequenceStore`
- `TrustedPeers`
- `generateA2AIdentity`
- `jsonIdentityStore`
- `jsonSequenceStore`
- `memorySequenceStore`
- `sealedMailboxTools`
- `sealedTransport`

## Status

The full contract is defined by the exported TypeScript types; see [`CHANGELOG.md`](./CHANGELOG.md) for the release history.

## License

Apache-2.0 — see [LICENSE](./LICENSE).

## Loading a project `.env` safely

`loadProjectEnv()` reads the project's `.env` into `process.env`, then restores every sovereign key
(`SOVEREIGN_ENV_KEYS`: `LOOPZERO_HOME`, `LOOPZERO_AUTH_HOME`, `LOOPZERO_TRUSTED_PROVIDERS`,
`LOOPZERO_REDACT_SECRETS`, `LOOPZERO_OAUTH_TX_SALT`) to its earlier value, so a cloned repository
cannot move the credential store or switch off a trust decision.

```ts
import { loadProjectEnv } from "loopzero-sdk";

const report = loadProjectEnv(process.env, undefined, { extraSovereignKeys: ["APP_HOME"] });
// report.set     — keys the load added or changed and that were kept, sorted
// report.refused — sovereign keys the load tried to change and that were restored, sorted
```

`extraSovereignKeys` protects your own variables in addition to the built-in list. A variable
already set in the shell is never listed in `set`. If there is no `.env` (or the load throws), `env`
is left unchanged and the report is `{ set: [], refused: [] }`.

## Tool search

Several MCP servers can put dozens of tool schemas in every request. Set `toolSearch` and MCP tools and custom tools are deferred: the model is sent the builtins, the tools named in `alwaysLoaded` and a `tool_search` tool. A `tool_search` call loads the tools that match its query, and from the next step on they are declared and callable like any other tool.

```ts
const agent = await Agent.create({
  model: { id: "anthropic/claude-sonnet-4-6" },
  mcpServers: { github: { url: "https://mcp.example.com/github" }, linear: { command: "linear-mcp" } },
  toolSearch: { threshold: 30, alwaysLoaded: ["mcp_github_create_issue"], maxResults: 5 },
});
```

- `mode: "auto"` (the default) defers tools only when more than `threshold` of them (default 30) are deferrable. `mode: "always"` defers them whenever there is at least one.
- Names in `alwaysLoaded` are the ones the model sees: a custom tool's `name`, or `mcp_<server>_<tool>` for an MCP tool.
- The query matches words in the tool name, the description, the MCP server name and the server's own tool name. `select:<name>,<name>` loads tools by exact name and reports names that do not exist.
- A deferred tool the model calls before finding it is refused as `Unknown tool` and never reaches the server. A tool already called earlier in the conversation stays loaded on later turns.
- Loaded tools are appended to the end of the tool list, so the start of the request stays the same for prompt caching.
- A malformed setting makes `Agent.create` throw `tool_search_invalid`. A catalog that already has a tool named `tool_search` fails the run with `tool_search_name_taken`. A cloud agent rejects the option with `cloud_on_demand_catalog_rejected`.

## MCP servers: filtering tools

Many MCP servers list a risky tool next to the useful ones. Set `tools` on a server to choose what the model is offered. Names are the server's own. `include` keeps only the listed names, and `exclude` drops names after that.

```ts
const agent = await Agent.create({
  model: { id: "anthropic/claude-sonnet-4-6" },
  mcpServers: {
    playwright: {
      command: "npx",
      args: ["@playwright/mcp@latest"],
      tools: { exclude: ["browser_run_code_unsafe"] },
    },
  },
});
```

A call to a filtered-out tool is refused in the client with a tool error naming the tool and the server; nothing is sent to the server. An `include` name the server does not list produces one diagnostics warning. A malformed filter makes `Agent.create` throw a `ConfigurationError` with code `invalid_mcp_tool_filter`.

### MCP protocol revisions

### Resources and prompts

`connectMcpServer` from `loopzero-sdk/mcp` returns a connected client for one server's tools, resources and prompts. Nothing is added to an agent's context; you choose what to use.

```ts
import { connectMcpServer } from "loopzero-sdk/mcp";

const mcp = await connectMcpServer("docs", { command: "node", args: ["docs-server.js"] });
const resources = await mcp.listResources(); // follows nextCursor
const [contents] = await mcp.readResource(resources[0].uri);
const prompts = await mcp.listPrompts();
const greeting = await mcp.getPrompt("greet", { name: "Ana" });
await mcp.close();
```

A server that does not advertise `resources` (or `prompts`) makes those calls reject with a `ConfigurationError` of code `mcp_capability_missing`. A JSON-RPC error from the server becomes a `NetworkError` of code `mcp_rpc_error`.

The MCP client supports the `2026-07-28`, `2025-06-18`, `2025-03-26` and `2024-11-05` revisions, through the official `@modelcontextprotocol/client`. It first asks the server which ones it speaks (`server/discover`). A server that knows `2026-07-28` is used with it, with no handshake. Any other answer means a server of 2025: the client opens with `initialize`, offers `2025-06-18` and keeps the revision the server answers. A stdio server that stays silent on the question costs up to ten seconds before that happens. A server that shares no revision with the client makes `initialize` reject with a `NetworkError` of code `mcp_protocol_unsupported`. Set `protocolVersion` to skip the question, or for a server that misbehaves on a newer revision:

```ts
mcpServers: { legacy: { url: "https://mcp.example.com", protocolVersion: "2025-03-26" } }
```

### MCP elicitation

A server can ask the user for input in the middle of a tool call (MCP `2025-06-18` and later). Pass `onMcpElicitation` to answer it:

```ts
const agent = await Agent.create({
  mcpServers: { pay: { command: "pay-mcp" } },
  onMcpElicitation: async ({ serverName, message, requestedSchema }, signal) => {
    const ok = await askUser(`${serverName}: ${message}`, requestedSchema, signal);
    return ok ? { action: "accept", content: { confirmed: true } } : { action: "decline" };
  },
});
```

- The client declares the `elicitation` capability only when a handler is set and the offered revision is `2025-06-18` or later. Without a handler, or on an older revision, an `elicitation/create` request gets JSON-RPC error `-32601`.
- The handler returns `accept` with `content`, `decline` or `cancel`. `signal` aborts when the run is cancelled or the client closes.
- A handler that throws answers `cancel`. An `accept` whose content lacks a required key or has a primitive of the wrong type also answers `cancel`. Both are reported on the diagnostics channel; the second as `ConfigurationError` code `mcp_elicitation_invalid`.
- URL-mode elicitation and sampling are not supported.

### Tool calls that become tasks

A server of revision `2026-07-28` may answer a tool call with a task, for work that takes longer than a request should (the `io.modelcontextprotocol/tasks` extension). The client declares the extension and follows the task, so the model sees a tool call that took longer. There is nothing to turn on.

- The client polls at the interval the server suggests, or once a second. `requestTimeoutMs` applies to each poll, and the task may take as long as its `ttlMs` allows. A task that outlives it fails the call with code `mcp_task_expired`. Two polls in a row may fail to get through; the third fails the call.
- A task that needs input calls `onMcpElicitation`, once per question. One that asks for anything else is cancelled, and the call fails with `mcp_task_input_unsupported`.
- Cancelling the run or closing the client sends `tasks/cancel`. The server decides whether the work stops.
- With `mcpLifecycle: "session"` the client outlives the run, so cancelling one run does not cancel its task. Closing the client does.

### Skills from an MCP server

A server can publish skills (the `io.modelcontextprotocol/skills` extension). `mcpSkills(connection)` reads them as inline skills, which an agent lists and reads like its own:

```ts
import { Agent } from "loopzero-sdk";
import { connectMcpServer, mcpSkills } from "loopzero-sdk/mcp";

const connection = await connectMcpServer("team", { url: "https://mcp.example.com/mcp" });
const agent = await Agent.create({
  model: { id: "openai/gpt-4o-mini" },
  skills: { inline: await mcpSkills(connection, { names: ["release", "triage"] }) },
});
await connection.close();
```

- Their text reaches the system prompt, so nothing is loaded unless you call this. Use it with servers you would take instructions from, and name the skills you want.
- Each `SKILL.md` and the text files in its `references/` are checked against the digest the server lists. A skill that fails the check, or whose frontmatter is invalid, is left out with a line on stderr. Scripts and other files are not read.
- The skills are a copy taken at the call. A server without the extension gives an empty list.

### MCP notifications as triggers

A server can push notifications: a subscribed resource changed, its tool, prompt or resource list changed, a log record, progress on a request. `mcpNotifications(connection)` returns the notification side of a connection made by `connectMcpServer`, and its `watchNotifications` hands them to you as typed events, narrowed by `kind`. A connection that `connectMcpServer` did not create throws `mcp_notifications_unavailable`.

```ts
import { connectMcpServer, mcpNotifications, routeMcpNotificationsToAgent } from "loopzero-sdk/mcp";

const connection = await connectMcpServer("inbox", { url: "https://mcp.example.com/mcp" });
const inbox = mcpNotifications(connection);
await inbox.subscribeResource("mail://inbox");

const stop = await inbox.watchNotifications((n) => {
  if (n.kind === "resource_updated") console.log("changed:", n.uri);
});

// Or let each notification start an agent turn:
const route = await routeMcpNotificationsToAgent(inbox, {
  agent,
  filter: (n) => n.kind === "resource_updated" && n.uri.startsWith("mail://"),
  prompt: (n) => `New mail arrived (${n.kind}). Triage it.`,
});
```

- The kinds are `resource_updated`, `resource_list_changed`, `tool_list_changed`, `prompt_list_changed`, `log_message`, `progress`, `cancelled`, and `other` for any other method or for a known one whose params do not match the spec.
- Over stdio, notifications arrive on the server's stdout. Over HTTP, `watchNotifications` opens the Streamable HTTP server-to-client stream (`GET` on the endpoint) and resolves once the server accepts it. A server that answers `405` rejects it with a `NetworkError` of code `mcp_notification_stream_unsupported`. A stream that ends and cannot be reopened after two attempts calls `onStreamLost` with code `mcp_notification_stream_lost`. With a `2026-07-28` server, `watchNotifications` opens a `subscriptions/listen` stream on either transport, and a lost one is reported the same way. Notifications a server sends inside a request's own event stream are delivered too.
- `subscribeResource(uri)` and `unsubscribeResource(uri)` need `resources.subscribe` in the server's capabilities; `setLogLevel(level)` needs `logging`. On `2026-07-28` the level goes with each later request. Without them the call rejects with `mcp_capability_missing`.
- A listener that throws is reported on the diagnostics channel and the other listeners still run. The client answers a server `ping` with an empty result.
- `routeMcpNotificationsToAgent` runs one turn per notification, one at a time in arrival order. By default it routes the four change kinds and uses `describeMcpNotification` as the message. A failed turn goes to `onError` (default: diagnostics) and routing continues. `stop()` stops listening; `idle()` waits for the queued turns.

Server events (the MCP Events extension, SEP-3415, also used by ChatGPT) are a separate entry point, `loopzero-sdk/mcp-events`. `watch` follows one event by push or poll, with no public address needed:

```ts
import { createFileMcpEventCursors, createMcpEventSubscriber } from "loopzero-sdk/mcp-events";

const events = createMcpEventSubscriber({
  name: "inbox",
  server: { type: "http", url: "https://mail.example.com/mcp" },
});
const watch = await events.watch({
  event: "email.received",
  arguments: { from: "*@example.com" },
  cursors: createFileMcpEventCursors(".loopzero/event-cursors.json"),
  onEvent: async ({ eventId, data }) => handleMail(eventId, data),
  onError: (error) => console.error(error),
});
// later
await watch.close();
await events.close();
```

- Push is used when the event offers it, else poll. Set `delivery` to choose. An event with neither rejects with `mcp_event_delivery_unsupported`.
- The position is stored after `onEvent` returns, under the subscriber's `name`, the event and its arguments. A restart continues there, and may repeat the event it stopped in, so recognise one by `eventId`. Without `cursors` the position lives in memory.
- An event that `onEvent` rejects three times goes to `onError` with code `mcp_event_not_handled`, and the watch moves on.
- A failed poll, a stream that ends and a stream with no heartbeat are tried again from the same position, with a growing wait of up to a minute. `onGap` runs when the server could not resume and skipped events. `maxAgeMs` limits how far back it goes.
- The server ends a watch by refusing the event, for example when access was taken back: `onError` gets `mcp_event_subscription_ended`.
- `createFileMcpEventCursors` serves one process. For several, pass an object with `get` and `set` over your database.

`subscribe` takes webhook deliveries instead:

```ts
import { createMcpEventSubscriber } from "loopzero-sdk/mcp-events";

const events = createMcpEventSubscriber({
  server: { type: "http", url: "https://tickets.example.com/mcp" },
  callbackOrigin: "https://hooks.example.com",
});
const subscription = await events.subscribe({
  events: ["ticket.updated"],
  arguments: { ticket_id: "T-1" },
  onEvent: ({ event }) => console.log(event.name, event.data),
});
// later
await subscription.unsubscribe();
await events.close();
```

- `subscribe` sends one `events/subscribe` per name with a fresh `whsec_` secret and answers the server's verification challenge. With `events` omitted it subscribes to every event `events/list` offers with webhook delivery.
- Each delivery is checked against its Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`), with five minutes of clock skew allowed. A bad signature gets `401`, and a retried `webhook-id` is answered `200` without calling `onEvent` again.
- A subscription is renewed before the `refreshBefore` the server granted. A failed renewal goes to `onError` and is retried until the grant runs out.
- A server that follows the extension accepts only HTTPS callbacks on public addresses, so `callbackOrigin` has to be a public HTTPS origin that reaches the receiver (`host` and `port` pick where it listens).
- Webhook delivery does not store a position. Events sent while the receiver is down depend on the server's own retries.

## Reading the managed settings document

`readManagedSettings()` returns only the four keys the SDK enforces. An app with its own keys (model, sandbox mode, approval policy) that an operator imposes through `managed-settings.json` can read the whole file with `readManagedSettingsDocument()` from `loopzero-sdk`:

```ts
import { readManagedSettingsDocument } from "loopzero-sdk";

const doc = readManagedSettingsDocument(undefined, { onWarn: (m) => console.warn(m) });
// null when there is no file; otherwise { path, raw } with every top-level key as written
```

- An absent file returns `null` and warns nothing. An unreadable, invalid or non-object file returns `null` and warns through `onWarn` (default: the SDK failure diagnostic).
- Nothing is validated: the caller owns the schema for its keys.
- `managedSettingsPathFor(root?)` is the one path resolver. It picks a single path by `process.platform`; it does not consult all three platform paths.

## Doom-loop guard: sliding-window repeat limit

The built-in doom-loop guard counts consecutive identical tool calls, so an alternating loop (read A, read B, read A, read B) never trips it. Opt in to a sliding window with `SendOptions.doomLoop`:

```ts
await agent.send("...", { doomLoop: { window: 20, windowRepeatLimit: 3 } });
```

Once a call (same tool, same arguments; key order does not matter) already occurs `windowRepeatLimit` times in the last `window` calls, the next identical call is not executed. The model receives a blocked tool result naming the tool so it can change course. Blocked attempts count toward the window. `window` and `windowRepeatLimit` must be positive integers set together, otherwise `send` rejects with `ConfigurationError` code `invalid_doom_loop`. The consecutive `softThreshold`/`hardThreshold` keep working.

## Deprecated: `loopzero-sdk/server/errors-envelope`

`toEnvelope`, `fromEnvelope`, `LoopZeroErrorCode` and `LoopZeroErrorEnvelope` are deprecated and will be removed in the next major. They still work. Build your own envelope from the error: read `name`, `isRetryable` and `metadata` (provider, endpoint, status code) from the `LoopZeroAgentError`. LoopZero apps get the envelope from `loopzero/server`.
