/**
 * Who owns a session, and how ownership changes hands. The owner lives in the `SessionStore`, beside
 * the records, so every process that shares the store sees the same owner.
 */
import { LoopZeroAgentError } from "../../errors.js";
import type { SessionStore } from "../../types/session-store.js";

/**
 * Why an owner was refused. `code` is one of:
 * - `session_owner_invalid`: the owner id is not a non-empty string;
 * - `session_owner_unsupported`: the store has no `readOwner` and `writeOwner`;
 * - `session_owner_mismatch`: the session already belongs to someone else;
 * - `session_transfer_no_policy`: `transferSession` was called without a policy;
 * - `session_transfer_denied`: the policy refused the transfer.
 *
 * @public
 */
export class SessionOwnerError extends LoopZeroAgentError {
  override readonly name: string = "SessionOwnerError";

  constructor(
    message: string,
    code:
      | "session_owner_invalid"
      | "session_owner_unsupported"
      | "session_owner_mismatch"
      | "session_transfer_no_policy"
      | "session_transfer_denied",
  ) {
    super(message, { code, isRetryable: false });
  }
}

/** What a {@link SessionTransferPolicy} is asked to decide. @public */
export interface SessionTransferRequest {
  readonly agentId: string;
  /** The current owner, or `undefined` when the session has none. */
  readonly from: string | undefined;
  readonly to: string;
}

/** Decides whether a session may change owner. Resolve `true` to allow it. @public */
export type SessionTransferPolicy = (request: SessionTransferRequest) => boolean | Promise<boolean>;

/** Options for {@link transferSession}. @public */
export interface TransferSessionOptions {
  /** Required. A transfer with no policy is refused, so ownership never moves by default. */
  readonly policy?: SessionTransferPolicy;
}

/** What {@link transferSession} changed. @public */
export interface TransferSessionResult {
  readonly from: string | undefined;
  readonly to: string;
}

type OwnerStore = SessionStore & Required<Pick<SessionStore, "readOwner" | "writeOwner">>;

function ownerStore(store: SessionStore, agentId: string): OwnerStore {
  if (typeof store.readOwner !== "function" || typeof store.writeOwner !== "function") {
    throw new SessionOwnerError(
      `session "${agentId}": the session store keeps no owner (it has no readOwner and writeOwner), so an owner cannot be recorded or checked`,
      "session_owner_unsupported",
    );
  }
  return store as OwnerStore;
}

function validOwner(ownerId: unknown, field: string): string {
  if (typeof ownerId !== "string" || ownerId.trim() === "") {
    throw new SessionOwnerError(
      `${field} must be a non-empty string, got ${JSON.stringify(ownerId)}`,
      "session_owner_invalid",
    );
  }
  return ownerId;
}

/**
 * Records `ownerId` on a session that has no owner yet, and refuses a session another owner holds.
 * Called when an agent starts with `local.sessionOwnerId`; a no-op when it is not set.
 *
 * Two processes claiming the same unowned session at once can both write; a store with a writer
 * lease serializes them, because the lease is taken first.
 */
export async function claimSessionOwner(
  store: SessionStore,
  agentId: string,
  ownerId: string | undefined,
): Promise<void> {
  if (ownerId === undefined) return;
  const owner = validOwner(ownerId, "local.sessionOwnerId");
  const owners = ownerStore(store, agentId);
  const current = await owners.readOwner(agentId);
  if (current === undefined) {
    await owners.writeOwner(agentId, owner);
    return;
  }
  if (current !== owner) {
    throw new SessionOwnerError(
      `session "${agentId}" belongs to another owner, not "${owner}"; transfer it with transferSession first`,
      "session_owner_mismatch",
    );
  }
}

/**
 * Moves `agentId`'s session to `ownerId` when `options.policy` allows it. Without a policy the
 * transfer is refused, so a caller has to decide who may move sessions before any can move.
 *
 * @public
 */
export async function transferSession(
  store: SessionStore,
  agentId: string,
  ownerId: string,
  options: TransferSessionOptions = {},
): Promise<TransferSessionResult> {
  const to = validOwner(ownerId, "transferSession ownerId");
  const owners = ownerStore(store, agentId);
  const { policy } = options;
  if (policy === undefined) {
    throw new SessionOwnerError(
      `transferSession: session "${agentId}" was not moved because no policy was given; pass { policy } to decide who may move sessions`,
      "session_transfer_no_policy",
    );
  }
  const from = await owners.readOwner(agentId);
  if ((await policy({ agentId, from, to })) !== true) {
    throw new SessionOwnerError(
      `transferSession: the policy refused moving session "${agentId}" to "${to}"`,
      "session_transfer_denied",
    );
  }
  await owners.writeOwner(agentId, to);
  return { from, to };
}
