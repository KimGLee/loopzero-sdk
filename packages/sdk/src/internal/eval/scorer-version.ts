/**
 * What tells one edit of a scorer from the next: the version it declares, or a hash of its code and
 * of the options it was made with.
 *
 * Internal module, not part of the public API.
 */

import { createHash } from "node:crypto";
import type { NamedScorer, Scorer } from "../../types/eval.js";

const madeWith = new WeakMap<Scorer, string>();

/** An option as text. A client or a sandbox counts by its class, and a credential not at all. */
function optionText(key: string, value: unknown): unknown {
  if (key === "apiKey") return undefined;
  if (typeof value === "function" || value instanceof RegExp) return String(value);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const proto = Object.getPrototypeOf(value) as { constructor?: { name?: string } } | null;
  return proto === null || proto === Object.prototype ? value : `[${proto.constructor?.name}]`;
}

/** Make every factory of `factories` remember the options of the scorers it returns. */
export function rememberOptions(
  factories: Record<string, (...args: never[]) => NamedScorer>,
): void {
  for (const [name, make] of Object.entries(factories)) {
    factories[name] = (...args) => {
      const made = make(...args);
      madeWith.set(made.score, JSON.stringify(args, optionText));
      return made;
    };
  }
}

export function scorerVersion(scorer: Scorer | NamedScorer): string {
  const { score, version } =
    typeof scorer === "function" ? { score: scorer, version: undefined } : scorer;
  if (version !== undefined) return version;
  return createHash("sha256")
    .update(`${String(score)}\n${madeWith.get(score) ?? ""}`)
    .digest("hex")
    .slice(0, 16);
}
