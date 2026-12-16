/**
 * Which ACP session a piece of work runs for.
 *
 * One agent may serve several sessions, and every session installs its own permission veto on that
 * agent's shared plugin manager. The prompt handler runs each `agent.send` inside the scope of its
 * session, so a veto can tell its own session's tool calls from another's.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage<string>();

/** Run `work` as the work of `sessionId`; everything it starts inherits the scope. */
export function runInSession<T>(sessionId: string, work: () => T): T {
  return scope.run(sessionId, work);
}

/**
 * True when the current work belongs to a session other than `sessionId`. Work outside any session
 * scope belongs to no other session, so a veto still gates it (fail closed).
 */
export function belongsToAnotherSession(sessionId: string): boolean {
  const current = scope.getStore();
  return current !== undefined && current !== sessionId;
}
