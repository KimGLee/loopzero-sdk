---
"loopzero-sdk-budget": minor
"loopzero-storage-postgres": minor
---

`loopzero-sdk-budget` gets a ledger for spend that is paid before the call, with a cap per key and UTC calendar period.

- `SpendLedger` reserves a cost with `reserve(entry, { capUsd, period })` and answers `reserved` with the reservation, or `over_cap` without recording anything. `release(id)` gives a reservation back, and releasing it again does nothing. `spent(key, period, now?)` reads the period's total.
- `SpendPeriod` is `"utc-day"` or `"utc-month"`. `periodBounds(period, now)` gives its start (inclusive) and end (exclusive) in UTC. It is a separate type from the core `BudgetWindow`, so the core package does not change.
- `createMemorySpendLedger({ now? })` keeps reservations in one process and takes a clock for tests.
- `reserveOrThrow` throws `SpendCapExceededError` (code `spend_cap_exceeded`) in place of `over_cap`.
- `spendGate(ledger, { key, capUsd, period, tags? })` has the shape of `SpendGate` from `loopzero-sdk-tools/voice`, so `createCachedSpeech` can pay under the cap. Neither package depends on the other.

`loopzero-storage-postgres` gets `PostgresSpendLedger`, the same ledger for every process that shares a table. A reservation takes an advisory lock on its key in a transaction, sums the period and inserts the row only when it fits, so racing processes never pass the cap. Amounts are stored as `NUMERIC`. The table (`table`, default `loopzero_spend`) is created on first use and its name is checked as a SQL identifier. `loopzero-sdk-budget` is a new optional peer dependency, needed for the types.
