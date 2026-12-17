# loopzero-sdk-budget

USD-cost-aware `BudgetTracker` impls for [`loopzero-sdk`](https://www.npmjs.com/package/loopzero-sdk).
Consumes the kernel-facing `BudgetTracker` port (SDK 2.0 Phase 2 / T2.1 —
ADR D1, interface inversion).

## Install

```bash
pnpm add loopzero-sdk-budget
```

`loopzero-sdk` (>=4.0.0) is a peer dependency — install it alongside. Nothing else is required:
this package has no runtime dependencies of its own.

```ts
import { Agent } from "loopzero-sdk";
import { createUsdBudgetTracker } from "loopzero-sdk-budget";

const agent = await Agent.create({
  agentId: "support-bot",
  model: { id: "anthropic/claude-3-5-haiku-latest" },
  budgetTracker: createUsdBudgetTracker({ maxUsd: 5 }), // hard $5 cap
  // ...other options
});

// During the run, check spend from outside:
const spent = (agent.budgetTracker as ReturnType<typeof createUsdBudgetTracker>).getTotalUsd();
console.log(`Spent so far: $${spent.toFixed(4)}`);
```

## What ships today

### USD-cost tracker (BudgetTracker port impl)

- `createUsdBudgetTracker({ maxTokens?, maxUsd?, pricing? })` — extends
  the counter-based reference from sdk-core with per-model USD cost
  computation. Built-in pricing table covers the most-used
  OpenAI / Anthropic / Google models; supply `pricing` to override or
  add custom models.
- `BUILTIN_PRICING` (read-only) — the static table powering the built-in
  rates. Export so consumers can audit current values.
- `computeUsdCost(pricing, model, type, tokens)` — pure helper for
  ad-hoc cost calc outside the tracker.

### Budget facade (Phase 2 physical Stage 1 — iter 19)

The Budget facade primitives (registry, ledger, enforcement,
normalize-usage, calendar-window) were physically extracted from sdk-core
to this package:

```ts
import {
  // Registry — manage named Budget instances
  createBudget, getBudget, listBudgets, deleteBudget, snapshotAll,
  defaultMode, getBudgetOptionsRaw,
  // Enforcement — preflight + threshold callbacks
  preflightCheck, chargeAndCheckThresholds,
  // Usage normalization — Anthropic / OpenAI Chat / OpenAI Responses
  inferApiMode, normalizeUsage,
  // Calendar window helpers — UTC-aligned 1h/1d/1w/30d/365d
  startOfDayUtc, startOfWeekUtc, windowStartMs,
  // Low-level ledger ops
  charge, spentIn,
} from "loopzero-sdk-budget";
```

sdk-core retains its own copies for v1.x sync API back-compat. Consumers
SHOULD migrate to importing from `loopzero-sdk-budget` directly before
sdk-core v3.0 (which will drop the duplicated source).

### Spend paid before the call

A provider billed per request (speech, video, images) is paid before it answers. `SpendLedger`
reserves the cost under a cap for one key and one UTC calendar period, and refuses when it would
not fit, so nothing is spent past the cap:

```ts
import { createMemorySpendLedger, reserveOrThrow, spendGate } from "loopzero-sdk-budget";

const ledger = createMemorySpendLedger();
const cap = { capUsd: 50, period: "utc-month" } as const;

const result = await ledger.reserve({ key: "elevenlabs", costUsd: 0.3 }, cap);
if (result.status === "over_cap") throw new Error(`spent ${result.spentUsd} of ${result.capUsd}`);
try {
  await callTheProvider();
} catch (err) {
  await ledger.release(result.reservation.id); // the provider never served it
  throw err;
}

// The same with a typed error (code "spend_cap_exceeded"):
await reserveOrThrow(ledger, { key: "elevenlabs", costUsd: 0.3 }, cap);

// As the `spend` gate of createCachedSpeech from loopzero-sdk-tools/voice:
const spend = spendGate(ledger, { key: "elevenlabs", ...cap });
```

`periodBounds("utc-month", now)` gives the period's start (inclusive) and end (exclusive). A month
starts at midnight UTC on the first, whatever the host's time zone. Releasing a reservation twice
gives it back once. `assertSpendInputs(entry, cap)` is the input check every ledger runs before it
reads or writes, exported so another implementation refuses the same inputs.

`createMemorySpendLedger` holds the reservations in one process. Two processes each keep their own,
so together they can spend twice the cap. When more than one process shares a cap, use
`PostgresSpendLedger` from `loopzero-storage-postgres/spend`, which serializes the reservations of
a key in the database.

The run budget above (`createBudget`, `createUsdBudgetTracker`) counts tokens after the model
answered, for one process. Use it to stop an agent run; use a `SpendLedger` to refuse a paid call
before it is made.

## When to use vs `createCounterBudgetTracker` (sdk-core)

| Need | Use |
|------|-----|
| Cap iterations only | `createCounterBudgetTracker` from `loopzero-sdk` |
| Cap raw token count | either (counter is lighter) |
| Cap USD spend | **`createUsdBudgetTracker` from `loopzero-sdk-budget`** |
| Need custom pricing logic | extend the contract directly — `BudgetTracker` is the port |

## Architecture

This package is a **port consumer**, not a kernel mod. The contract
lives in `loopzero-sdk/internal/runtime/budget-tracker.ts` and is
exposed to consumers via:

```ts
import type {
  BudgetTracker,
  BudgetUsageEvent,
  BudgetCheck,
  BudgetTotal,
} from "loopzero-sdk";
```

The agent loop calls `tracker.track(...)` after each LLM completion and
`tracker.check()` before each iteration. Your impl fulfills the
contract; sdk-core never imports this package directly — that's the
seam that makes the split possible.

## Cross-package coupling

sdk-budget's `ledger` consumes `withCwdMutex` from sdk-core via the
main `loopzero-sdk` barrel (per ADR-008). The mutex's process-level
Map is shared across all consumers via Node ESM's module-cache
guarantee — `internal/budget/ledger.ts` in this package serializes
writes against the SAME registry that sdk-core's `internal/memory`
subsystem uses. No double-mutex hazard.

## Roadmap

- v0.2: Pluggable pricing source (fetch live rates).
- v0.3: Ledger persistence (Postgres / SQLite adapters).
- v0.4: Per-user / per-tenant budget aggregation.

## API reference

Every symbol this package exports, with the exact specifier to import it from, is in the generated
capability map that ships inside `loopzero-sdk`:

```
node_modules/loopzero-sdk/docs/harness-capability-map.md   # symbol -> import specifier
node_modules/loopzero-sdk/docs/error-codes.md              # every `code` an error can carry
```

Both are generated from the built type declarations, so they describe the version you installed
rather than the version someone wrote a page about.

## License

Apache-2.0 © getloopscale
