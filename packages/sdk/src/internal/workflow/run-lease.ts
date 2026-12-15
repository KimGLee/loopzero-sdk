/**
 * The lease of one durable run (`durability: "step"`): one worker holds the run across every process
 * that shares the store, and only the holder may write its snapshot.
 *
 * Internal module, not part of the public API.
 */

import type { WorkflowOptions, WorkflowRunLeases, WorkflowSnapshot } from "../../types/workflow.js";
import { WorkflowAlreadyRunningError, WorkflowLeaseLostError } from "../../workflow-errors.js";
import { getSnapshotStoreFor } from "./snapshot-store.js";

const DEFAULT_LEASE_MS = 30_000;

/** Where a run's snapshot is written: fenced by its lease, or straight to a store without leases. */
export interface RunLease {
  /** Aborts with a `WorkflowLeaseLostError` once the lease is lost; never without leases. */
  readonly signal: AbortSignal;
  readonly lost: boolean;
  /** Whether this worker still holds the run, asked of the store. */
  confirm(): Promise<boolean>;
  save(snapshot: WorkflowSnapshot): Promise<void>;
  deleteSnapshot(): Promise<void>;
  /** Give the run up, so it does not read as abandoned. Safe to call twice. */
  release(): Promise<void>;
}

/** The leases of the workflow's store, when the run is durable and the store has them. */
export function runLeasesOf(options: WorkflowOptions): WorkflowRunLeases | undefined {
  if (options.persistence?.durability !== "step") return undefined;
  return getSnapshotStoreFor(options).leases;
}

function unleased(options: WorkflowOptions, runId: string): RunLease {
  const store = getSnapshotStoreFor(options);
  return {
    signal: new AbortController().signal,
    lost: false,
    confirm: () => Promise.resolve(true),
    save: (snapshot) => store.save(snapshot),
    deleteSnapshot: () => store.delete(runId),
    release: () => Promise.resolve(),
  };
}

class HeldLease implements RunLease {
  readonly #token = globalThis.crypto.randomUUID();
  readonly #controller = new AbortController();
  #timer: ReturnType<typeof setInterval> | undefined;
  #heldUntil = 0;
  #released = false;

  constructor(
    private readonly leases: WorkflowRunLeases,
    private readonly runId: string,
    private readonly leaseMs: number,
  ) {}

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  get lost(): boolean {
    return this.#controller.signal.aborted;
  }

  async claim(): Promise<boolean> {
    const asked = performance.now();
    if (!(await this.leases.claim(this.runId, this.#token, this.leaseMs))) return false;
    this.#heldUntil = asked + this.leaseMs;
    this.#timer = setInterval(() => void this.#renew(), Math.max(1, Math.floor(this.leaseMs / 3)));
    this.#timer.unref();
    return true;
  }

  async confirm(): Promise<boolean> {
    await this.#renew();
    return !this.lost;
  }

  async save(snapshot: WorkflowSnapshot): Promise<void> {
    if (!(await this.leases.save(snapshot, this.#token))) throw this.#lose();
  }

  async deleteSnapshot(): Promise<void> {
    if (!(await this.leases.delete(this.runId, this.#token))) throw this.#lose();
  }

  async release(): Promise<void> {
    clearInterval(this.#timer);
    // A lost lease is another worker's, or still names the run as abandoned: either way, keep it.
    if (this.lost || this.#released) return;
    this.#released = true;
    try {
      await this.leases.release(this.runId, this.#token);
    } catch (err) {
      // The run's own outcome stands; the lease ends by itself.
      process.emitWarning(
        `the lease of workflow run "${this.runId}" was not released: ${err instanceof Error ? err.message : String(err)}`,
        "WorkflowLeaseNotReleased",
      );
    }
  }

  async #renew(): Promise<void> {
    if (this.lost || this.#released) return;
    const asked = performance.now();
    try {
      if (await this.leases.renew(this.runId, this.#token, this.leaseMs)) {
        this.#heldUntil = asked + this.leaseMs;
        return;
      }
    } catch {
      // The store did not answer. The lease still holds until it ends, and the next tick asks again.
      if (performance.now() < this.#heldUntil) return;
    }
    if (!this.#released) this.#lose();
  }

  #lose(): WorkflowLeaseLostError {
    const err = new WorkflowLeaseLostError(this.runId);
    clearInterval(this.#timer);
    this.#controller.abort(err);
    return err;
  }
}

/** Take the run for this worker. Throws `WorkflowAlreadyRunningError` while another one holds it. */
export async function acquireRunLease(options: WorkflowOptions, runId: string): Promise<RunLease> {
  const leases = runLeasesOf(options);
  if (leases === undefined) return unleased(options, runId);
  const lease = new HeldLease(leases, runId, options.persistence?.leaseMs ?? DEFAULT_LEASE_MS);
  if (!(await lease.claim())) throw new WorkflowAlreadyRunningError(options.name, runId);
  return lease;
}
