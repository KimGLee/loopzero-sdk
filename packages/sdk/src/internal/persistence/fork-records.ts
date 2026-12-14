/**
 * The one rule every `SessionStore.forkRecords` follows: which records of the source are copied,
 * and how a copied record whose parent was left out is re-linked. A store reads the source, calls
 * {@link selectForkedRecords}, and writes the result to an empty target.
 */
import { LoopZeroAgentError } from "../../errors.js";
import type { SessionRecord } from "../../types/session-record.js";
import type { ForkRecordsOptions, SessionStore } from "../../types/session-store.js";

/**
 * Why a fork was refused. `code` is one of:
 * - `session_fork_target_exists`: the target session already has records;
 * - `session_fork_same_session`: source and target are the same session;
 * - `session_fork_invalid_options`: an option is out of range or not a timestamp.
 *
 * @public
 */
export class SessionForkError extends LoopZeroAgentError {
  override readonly name: string = "SessionForkError";

  constructor(
    message: string,
    code:
      | "session_fork_target_exists"
      | "session_fork_same_session"
      | "session_fork_invalid_options",
  ) {
    super(message, { code, isRetryable: false });
  }
}

function invalid(message: string): SessionForkError {
  return new SessionForkError(`forkRecords: ${message}`, "session_fork_invalid_options");
}

function timestampOf(field: "since" | "until", value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw invalid(`filter.${field} must be an ISO-8601 timestamp, got "${value}"`);
  }
  return parsed;
}

function cutAtIndex(
  records: readonly SessionRecord[],
  beforeRecordIndex: number | undefined,
): readonly SessionRecord[] {
  if (beforeRecordIndex === undefined) return records;
  if (!Number.isInteger(beforeRecordIndex) || beforeRecordIndex < 0) {
    throw invalid(`beforeRecordIndex must be a non-negative integer, got ${beforeRecordIndex}`);
  }
  return records.slice(0, beforeRecordIndex);
}

function fromLastCompaction(records: readonly SessionRecord[]): readonly SessionRecord[] {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const record = records[i];
    if (record?.type === "system" && record.subtype === "compact_boundary") return records.slice(i);
  }
  return records;
}

function matcher(options: ForkRecordsOptions): (record: SessionRecord) => boolean {
  const since = timestampOf("since", options.filter?.since);
  const until = timestampOf("until", options.filter?.until);
  const wanted =
    options.filter?.recordIds === undefined ? undefined : new Set(options.filter.recordIds);
  return (record) => {
    if (wanted !== undefined && !wanted.has(record.uuid)) return false;
    if (since === undefined && until === undefined) return true;
    const at = Date.parse(record.timestamp);
    if (since !== undefined && !(at >= since)) return false;
    return until === undefined || at < until;
  };
}

/** The nearest ancestor of `uuid` that was kept, walking through the records that were not. */
function nearestKept(
  uuid: string | null,
  parentOf: ReadonlyMap<string, string | null>,
  kept: ReadonlySet<string>,
): string | null {
  const seen = new Set<string>();
  let current = uuid;
  while (current !== null && !kept.has(current)) {
    // A cycle in the parent links is corrupt history; stop rather than loop forever.
    if (seen.has(current)) return null;
    seen.add(current);
    current = parentOf.get(current) ?? null;
  }
  return current;
}

/**
 * The records `SessionStore.forkRecords` copies from `records` (the source, in append order), with
 * every parent link pointing at a record that is also copied. Throws `SessionForkError` with code
 * `session_fork_invalid_options` for an option out of range. Never changes `records`.
 *
 * @public
 */
export function selectForkedRecords(
  records: readonly SessionRecord[],
  options: ForkRecordsOptions = {},
): SessionRecord[] {
  let window = cutAtIndex(records, options.beforeRecordIndex);
  if (options.sinceLastCompaction === true) window = fromLastCompaction(window);
  const keep = matcher(options);
  const selected = window.filter(keep);

  const parentOf = new Map(records.map((record) => [record.uuid, record.parentUuid]));
  const kept = new Set(selected.map((record) => record.uuid));
  return selected.map((record) => {
    const copy = structuredClone(record);
    copy.parentUuid = nearestKept(record.parentUuid, parentOf, kept);
    return copy;
  });
}

/** Refuses a fork whose source and target are the same session. */
export function refuseSelfFork(sourceAgentId: string, targetAgentId: string): void {
  if (sourceAgentId === targetAgentId) {
    throw new SessionForkError(
      `forkRecords: source and target are both "${sourceAgentId}"; a fork writes a new session`,
      "session_fork_same_session",
    );
  }
}

/** The refusal for a target that already has records. */
export function targetExists(targetAgentId: string, count: number): SessionForkError {
  return new SessionForkError(
    `forkRecords: target session "${targetAgentId}" already has ${count} record(s); fork into a new id`,
    "session_fork_target_exists",
  );
}

/**
 * `forkRecords` for a store whose own `readRecords` and `appendRecords` are enough: read both
 * sessions, refuse a non-empty target, append the selection. Not atomic across processes; a store
 * shared between processes implements the check and the write under its own lock.
 */
export async function forkThroughReadAndAppend(
  store: Pick<SessionStore, "readRecords" | "appendRecords">,
  sourceAgentId: string,
  targetAgentId: string,
  options?: ForkRecordsOptions,
): Promise<{ copied: number }> {
  refuseSelfFork(sourceAgentId, targetAgentId);
  const existing = await store.readRecords(targetAgentId);
  if (existing.length > 0) throw targetExists(targetAgentId, existing.length);
  const selected = selectForkedRecords(await store.readRecords(sourceAgentId), options);
  await store.appendRecords(targetAgentId, selected);
  return { copied: selected.length };
}
