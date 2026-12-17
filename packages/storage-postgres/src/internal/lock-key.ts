import { createHash } from "node:crypto";

/**
 * What an advisory lock protects. Part of the key, so two purposes never contend with each other.
 * `migrate` is the session family's migration lock; every other family migrates under
 * `migrate:<family>`, `task` serialises read-modify-write updates of one task, and `spend` serialises
 * the reservations of one spend key.
 */
export type LockPurpose = "migrate" | "append" | "lease" | "task" | "spend" | `migrate:${string}`;

/**
 * The 64-bit advisory-lock key for one purpose on one schema (and one agent, where it applies),
 * as the decimal string `pg_advisory_lock(bigint)` accepts.
 *
 * Derived from SHA-256 rather than the server's `hashtext`, which is 32 bits: at that width two
 * agent ids collide often enough that one agent would report another as busy. The schema name is
 * in the key, so two stores on different schemas of one database never block each other.
 */
export function advisoryLockKey(schemaName: string, purpose: LockPurpose, agentId = ""): string {
  const digest = createHash("sha256")
    .update(`loopzero-storage-postgres\0${schemaName}\0${purpose}\0${agentId}`)
    .digest();
  return digest.readBigInt64BE(0).toString();
}
