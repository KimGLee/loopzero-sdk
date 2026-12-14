---
"loopzero-sdk": minor
"loopzero-storage-postgres": minor
---

Fork and own sessions in any `SessionStore` (#35). `SessionStore.forkRecords(source, target, options?)` copies a session, or the part `beforeRecordIndex`, `sinceLastCompaction` or `filter: { since, until, recordIds }` selects, into a target that has no records; a kept record whose parent was left out is linked to its nearest kept ancestor, the source is never written, and a target with records is refused with `SessionForkError` (`session_fork_target_exists`). `selectForkedRecords` is the rule every store applies. `readOwner` and `writeOwner` keep a session's owner beside its records: `local.sessionOwnerId` records it on a new session and refuses a session another owner holds (`SessionOwnerError`, `session_owner_mismatch`), and `transferSession(store, id, ownerId, { policy })` moves it only when the policy allows, refusing a call with no policy. The file, SQLite, in-memory and PostgreSQL stores implement all three; PostgreSQL adds the `session_owners` table in schema version 2, which backups now carry. `forkTranscript` is unchanged.
