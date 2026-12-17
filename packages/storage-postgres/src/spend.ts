// `loopzero-storage-postgres/spend`: the spend ledger, apart from the main entry because it loads
// `loopzero-sdk-budget` at runtime. That package is an optional peer, so an app that only stores
// sessions, memory or usage never needs it installed.

export {
  PostgresSpendLedger,
  type PostgresSpendLedgerOptions,
} from "./postgres-spend-ledger.js";
