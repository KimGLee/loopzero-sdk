/**
 * The chain of handoffs a transfer belongs to, for the depth and pair guards.
 *
 * A transfer made while the receiver of another one runs continues that chain. Two transfers of one
 * run are separate branches: each starts from a copy.
 *
 * Internal module, not part of the public API.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { HandoffLoopError, HandoffPairLoopError } from "../types/handoff.js";

export interface HandoffChainState {
  /** Ordered chain of agentIds traversed so far (oldest first). */
  readonly chain: string[];
  /** Set of "<sender>-><receiver>" keys for pair-level loop detection (D221). */
  readonly seenPairs: Set<string>;
  /** Caller-supplied max depth (D218). */
  readonly maxDepth: number;
}

const running = new AsyncLocalStorage<HandoffChainState>();

/** The state for a transfer by `rootAgentId`. Inside a chain the smaller depth limit applies. */
export function createChainState(rootAgentId: string, maxDepth: number): HandoffChainState {
  const outer = running.getStore();
  if (outer === undefined) return { chain: [rootAgentId], seenPairs: new Set(), maxDepth };
  return {
    chain: [...outer.chain],
    seenPairs: new Set(outer.seenPairs),
    maxDepth: Math.min(outer.maxDepth, maxDepth),
  };
}

/** Run the receiver, so that the transfers it makes continue `state`. */
export function withinChain<T>(state: HandoffChainState, receive: () => Promise<T>): Promise<T> {
  return running.run(state, receive);
}

/**
 * Record a handoff hop. Throws on depth-exceed (D218) or pair-loop (D221).
 * Mutates the state in place.
 */
export function recordHop(
  state: HandoffChainState,
  senderAgentId: string,
  receiverAgentId: string,
): void {
  const pairKey = `${senderAgentId}->${receiverAgentId}`;
  if (state.seenPairs.has(pairKey)) {
    throw new HandoffPairLoopError(senderAgentId, receiverAgentId);
  }
  // Every agent in the chain is still running the send that started this transfer, and an agent
  // runs one send at a time, so a transfer back to one of them would wait for itself forever.
  if (state.chain.includes(receiverAgentId)) {
    throw new HandoffPairLoopError(senderAgentId, receiverAgentId, [...state.chain]);
  }
  state.seenPairs.add(pairKey);
  state.chain.push(receiverAgentId);
  // chain.length = nodes; depth = hops = chain.length - 1.
  const depth = state.chain.length - 1;
  if (depth > state.maxDepth) {
    throw new HandoffLoopError(state.maxDepth, [...state.chain]);
  }
}

export function currentDepth(state: HandoffChainState): number {
  return state.chain.length - 1;
}
