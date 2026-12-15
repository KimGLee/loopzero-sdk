# loopzero-cli — `loopzero-sdk`

Developer CLI for `loopzero-sdk`. Four subcommands at v1: `init`, `dev`,
`inspect`, `eval`. Adoption Roadmap #1.

## Install

```bash
# One-shot scaffold via npx (recommended for first use):
npx loopzero-cli init my-bot

# Or install globally:
pnpm add -g loopzero-cli
loopzero --help
```

## `loopzero-sdk init <project-name>`

Scaffold a new agent project from a bundled template.

```bash
loopzero-sdk init my-bot --template minimal
loopzero-sdk init local-rag --template ollama-local
loopzero-sdk init my-bot-tg --template telegram-bot
```

**Templates:**

- `minimal` — smallest possible Agent.create + send + stream.
- `ollama-local` — 100% local via Ollama (no remote API key).
- `telegram-bot` — Telegram bot via `loopzero-gateway` + grammy.

**Flags:**

- `-t, --template <name>` — template to use (prompts if omitted).
- `-f, --force` — overwrite non-empty destination.
- `-y, --yes` — skip prompts (CI mode).

## `loopzero-sdk dev`

Run your agent's entry point under `tsx --watch`.

```bash
loopzero-sdk dev                      # auto-detects src/index.ts or package.main
loopzero-sdk dev --entry src/bot.ts   # explicit entry
loopzero-sdk dev --env .env.local     # custom env file (default: .env)
```

## `loopzero-sdk inspect`

List what the SDK sees: builtin providers, embedding adapters, gateway
adapters, and the plugins an agent started in the current directory would load
(the project's `.loopzero/plugins` only; `~/.loopzero` is never read by the runtime, so it is not listed).

```bash
loopzero-sdk inspect
loopzero-sdk inspect --json                 # machine-readable
loopzero-sdk inspect --filter providers     # narrow to one kind
```

## `loopzero-sdk eval`

Run a `eval.config.{ts,mjs}` against a real LLM and emit a markdown
report.

```bash
loopzero-sdk eval                              # ./eval.config.ts → ./eval-report.md
loopzero-sdk eval --config my-eval.ts --output reports/run1.md
```

**Example `eval.config.ts`:**

```ts
import type { EvalConfig } from "loopzero-cli";

export default {
  dataset: [
    { input: "Say hello in one word.", expected: "hello" },
    { input: "What is 2+2?", expected: "4" },
  ],
  scorers: [
    {
      name: "contains-expected",
      score: (output, expected) =>
        typeof expected === "string" && output.toLowerCase().includes(expected.toLowerCase())
          ? { score: 1 }
          : { score: 0, reason: `expected "${expected}"` },
    },
  ],
  agent: {
    apiKey: process.env.LOOPZERO_API_KEY ?? "local",
    model: { id: "ollama/llama3.2:3b" },
    local: { cwd: process.cwd() },
  },
} satisfies EvalConfig;
```

The eval runner v1 wraps `Agent.batch` (ADR D134); when Roadmap #2
ships, internals swap to `Eval.run` — your config keeps working.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Unknown error |
| 2 | User error (bad flags, validation failure, etc.) |

## Architecture

See ADRs D193-D201 in `.claude/knowledge-base/adrs/`:

- D193: separate workspace package
- D194: commander routing
- D195: bin name `loopzero-sdk`
- D196: bundled templates (offline-friendly)
- D197: `dev` via `tsx --watch`
- D198: `inspect` is read-only
- D199: `eval` v1 wraps `Agent.batch`
- D200: 3 initial templates
- D201: `LoopZero.inspect.*` public API

## Requirements

- Node 22.19+.
- pnpm (recommended) or npm. Templates use pnpm scripts; npm/yarn
  users can manually translate.

## API reference

Every symbol this package exports, with the exact specifier to import it from, is in the generated
capability map that ships inside `loopzero-sdk`:

```
node_modules/loopzero-sdk/docs/harness-capability-map.md   # symbol -> import specifier
node_modules/loopzero-sdk/docs/error-codes.md              # every `code` an error can carry
```

Both are generated from the built type declarations, so they describe the version you installed
rather than the version someone wrote a page about.
