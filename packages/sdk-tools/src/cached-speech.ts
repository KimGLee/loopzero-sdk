/**
 * Speech paid for once: a batch of lines read from a {@link SpeechCacheStore}, and only the lines
 * it lacks sent to the provider, under one reservation of their price.
 */

import { VoiceProviderFailure } from "./internal/audio-api.js";
import type { SpeechCallOptions } from "./internal/speech-request.js";
import { type SpeechCacheEntry, type SpeechCacheStore, speechCacheKey } from "./speech-cache.js";
import type { TimedSpeech, TimedSpeechSynthesizer } from "./timed-speech.js";

/**
 * A reservation of spend made before a paid call. A ledger with a cap fits here without this
 * package depending on it.
 */
export interface SpendGate {
  /** Reserve the cost; `null` when it does not fit under the cap. */
  reserve(costUsd: number): Promise<string | null>;
  /** Give back a reservation nothing was spent on. */
  release(reservation: string): Promise<void>;
}

/** Options for {@link createCachedSpeech}. */
export interface CachedSpeechOptions {
  synthesize: TimedSpeechSynthesizer;
  cache: SpeechCacheStore;
  /** What the audio depends on besides the text (model, voice, voice settings); part of the key. */
  identity: readonly (string | number)[];
  /** The price of speaking one text, in USD. Omitted ⇒ nothing is reserved. */
  price?: (text: string) => number;
  /** Where the price is reserved. Needs `price`. */
  spend?: SpendGate;
}

/** One line of a batch; `cached` is true when no provider call was made for it. */
export type SpokenLine = TimedSpeech & { readonly cached: boolean };

/** A spoken batch, or the cost that did not fit under the cap (nothing was spoken then). */
export type SpokenBatch =
  | { readonly status: "spoken"; readonly lines: readonly SpokenLine[] }
  | { readonly status: "over_cap"; readonly costUsd: number };

/** What {@link createCachedSpeech} returns. */
export interface CachedSpeech {
  /**
   * Speak every line, in order. Lines the cache holds cost nothing; the price of the rest is
   * reserved in one call before the first is spoken, so the cap is all or nothing. When the first
   * paid line fails the reservation is released; after one line was paid for it is kept, and the
   * lines already spoken stay in the cache.
   */
  speakAll(lines: readonly string[], options?: SpeechCallOptions): Promise<SpokenBatch>;
}

const asSpeech = (entry: SpeechCacheEntry): TimedSpeech => ({
  audio: entry.audio,
  mimeType: entry.mimeType,
  words: entry.words ?? [],
  durationSeconds: entry.durationSeconds ?? 0,
});

/** The cost of the texts, each priced by `price`, which must answer a finite non-negative number. */
function costOf(texts: readonly string[], price: (text: string) => number): number {
  return texts.reduce((sum, text) => {
    const cost = price(text);
    if (!Number.isFinite(cost) || cost < 0) {
      throw new RangeError(`createCachedSpeech: price returned ${cost}, not a cost in USD`);
    }
    return sum + cost;
  }, 0);
}

/** Give a reservation back without hiding the failure that made it necessary. */
async function releaseAfter(spend: SpendGate, reservation: string, failure: unknown) {
  try {
    await spend.release(reservation);
  } catch (releaseFailure) {
    throw new AggregateError(
      [failure, releaseFailure],
      "createCachedSpeech: speech failed and its reservation was not released",
    );
  }
}

/** Refuse an empty line before anything is reserved, naming its position. */
function requireLines(lines: readonly string[]): void {
  lines.forEach((text, line) => {
    if (typeof text !== "string" || text.trim() === "") {
      throw new VoiceProviderFailure("speech", "invalid_request", { reason: "empty_text", line });
    }
  });
}

/** The entries the cache holds, and the texts it lacks, each key once and in first-seen order. */
async function lookUp(cache: SpeechCacheStore, keys: readonly string[], lines: readonly string[]) {
  const found = new Map<string, SpeechCacheEntry>();
  const missing = new Map<string, string>();
  for (const [line, key] of keys.entries()) {
    if (found.has(key) || missing.has(key)) continue;
    const entry = await cache.get(key);
    if (entry === undefined) missing.set(key, lines[line] as string);
    else found.set(key, entry);
  }
  return { found, missing };
}

/** A reservation, or `over_cap` with the cost, or no reservation when nothing is priced. */
async function reserve(
  missing: readonly string[],
  price: CachedSpeechOptions["price"],
  spend: SpendGate | undefined,
): Promise<{ reservation?: string } | { overCapUsd: number }> {
  if (missing.length === 0 || price === undefined || spend === undefined) return {};
  const costUsd = costOf(missing, price);
  const reservation = await spend.reserve(costUsd);
  return reservation === null ? { overCapUsd: costUsd } : { reservation };
}

/** The lines of the batch in order; a repeated text is spoken once and its repeats are cached. */
function assemble(
  keys: readonly string[],
  found: ReadonlyMap<string, SpeechCacheEntry>,
  spoken: ReadonlyMap<string, TimedSpeech>,
): SpokenLine[] {
  const seen = new Set<string>();
  return keys.map((key) => {
    const fresh = spoken.get(key);
    const cached = fresh === undefined || seen.has(key);
    seen.add(key);
    return { ...(fresh ?? asSpeech(found.get(key) as SpeechCacheEntry)), cached };
  });
}

/** Speech read from a cache first, with the price of what it lacks reserved before any call. */
export function createCachedSpeech(opts: CachedSpeechOptions): CachedSpeech {
  const { synthesize, cache, identity, price, spend } = opts;
  if (spend !== undefined && price === undefined) {
    throw new TypeError("createCachedSpeech: spend needs a price, or nothing would be reserved");
  }

  /** Speak the missing texts in order, caching each as soon as it is paid for. */
  async function speakMissing(
    missing: ReadonlyMap<string, string>,
    reservation: string | undefined,
    options: SpeechCallOptions | undefined,
  ): Promise<Map<string, TimedSpeech>> {
    const spoken = new Map<string, TimedSpeech>();
    for (const [key, text] of missing) {
      let speech: TimedSpeech;
      try {
        speech = await synthesize(text, options);
      } catch (err) {
        // Nothing was paid for yet, so the whole reservation goes back.
        if (spoken.size === 0 && spend !== undefined && reservation !== undefined) {
          await releaseAfter(spend, reservation, err);
        }
        throw err;
      }
      spoken.set(key, speech);
      await cache.put(key, speech);
    }
    return spoken;
  }

  return {
    async speakAll(lines, options) {
      requireLines(lines);
      const keys = lines.map((text) => speechCacheKey(...identity, text));
      const { found, missing } = await lookUp(cache, keys, lines);
      const booked = await reserve([...missing.values()], price, spend);
      if ("overCapUsd" in booked) return { status: "over_cap", costUsd: booked.overCapUsd };
      const spoken = await speakMissing(missing, booked.reservation, options);
      return { status: "spoken", lines: assemble(keys, found, spoken) };
    },
  };
}
