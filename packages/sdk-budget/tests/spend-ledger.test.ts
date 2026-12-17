/**
 * The spend ledger port as the in-memory ledger implements it: calendar periods in UTC, a cap
 * checked before the paid call, reservations given back once, and the adapter to the voice
 * package's `SpendGate`.
 */
import {
  createCachedSpeech,
  createMemorySpeechCache,
  type SpendGate,
  type TimedSpeech,
} from "loopzero-sdk-tools/voice";
import { describe, expect, it } from "vitest";

import {
  assertSpendInputs,
  createMemorySpendLedger,
  periodBounds,
  reserveOrThrow,
  SpendCapExceededError,
  spendGate,
} from "../src/index.js";

const MONTH_CAP_10 = { capUsd: 10, period: "utc-month" } as const;

describe("periodBounds", () => {
  it("puts the last second of December in December", () => {
    const { from, to } = periodBounds("utc-month", new Date("2026-12-31T23:59:59Z"));
    expect(from.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(to.toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("starts January at midnight UTC on the first", () => {
    const { from, to } = periodBounds("utc-month", new Date("2027-01-01T00:00:00Z"));
    expect(from.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(to.toISOString()).toBe("2027-02-01T00:00:00.000Z");
  });

  it("bounds a UTC day whatever the host time zone", () => {
    const { from, to } = periodBounds("utc-day", new Date("2026-03-08T23:30:00-03:00"));
    expect(from.toISOString()).toBe("2026-03-09T00:00:00.000Z");
    expect(to.toISOString()).toBe("2026-03-10T00:00:00.000Z");
  });

  it("refuses a period it does not know", () => {
    expect(() => periodBounds("30d" as never, new Date())).toThrow(RangeError);
  });
});

describe("createMemorySpendLedger", () => {
  it("reserves under the cap and refuses what would pass it without recording it", async () => {
    const ledger = createMemorySpendLedger();
    await ledger.reserve({ key: "voice", costUsd: 9.5 }, MONTH_CAP_10);

    const fits = await ledger.reserve({ key: "voice", costUsd: 0.4 }, MONTH_CAP_10);
    const over = await ledger.reserve({ key: "voice", costUsd: 0.6 }, MONTH_CAP_10);

    expect(fits.status).toBe("reserved");
    expect(over).toEqual({ status: "over_cap", spentUsd: 9.9, capUsd: 10 });
    expect(await ledger.spent("voice", "utc-month")).toBeCloseTo(9.9, 9);
  });

  it("reports the spend including the new reservation", async () => {
    const ledger = createMemorySpendLedger();
    await ledger.reserve({ key: "voice", costUsd: 2 }, MONTH_CAP_10);
    const result = await ledger.reserve({ key: "voice", costUsd: 3 }, MONTH_CAP_10);
    expect(result).toMatchObject({
      status: "reserved",
      spentUsd: 5,
      reservation: { key: "voice", costUsd: 3 },
    });
  });

  it("gives a reservation back once, however often it is released", async () => {
    const ledger = createMemorySpendLedger();
    await ledger.reserve({ key: "voice", costUsd: 4 }, MONTH_CAP_10);
    const second = await ledger.reserve({ key: "voice", costUsd: 3 }, MONTH_CAP_10);
    if (second.status !== "reserved") throw new Error("expected a reservation");

    await ledger.release(second.reservation.id);
    await ledger.release(second.reservation.id);
    await ledger.release("never-issued");

    expect(await ledger.spent("voice", "utc-month")).toBe(4);
  });

  it("starts a new month at midnight UTC with the clock it was given", async () => {
    let now = new Date("2026-12-31T23:59:59Z");
    const ledger = createMemorySpendLedger({ now: () => now });
    await ledger.reserve({ key: "voice", costUsd: 10 }, MONTH_CAP_10);
    expect((await ledger.reserve({ key: "voice", costUsd: 1 }, MONTH_CAP_10)).status).toBe(
      "over_cap",
    );

    now = new Date("2027-01-01T00:00:00Z");
    expect((await ledger.reserve({ key: "voice", costUsd: 10 }, MONTH_CAP_10)).status).toBe(
      "reserved",
    );
    expect(await ledger.spent("voice", "utc-month", new Date("2026-12-15T00:00:00Z"))).toBe(10);
  });

  it("keeps one cap per key", async () => {
    const ledger = createMemorySpendLedger();
    await ledger.reserve({ key: "voice", costUsd: 10 }, MONTH_CAP_10);
    expect((await ledger.reserve({ key: "video", costUsd: 10 }, MONTH_CAP_10)).status).toBe(
      "reserved",
    );
  });

  it("fits three reservations of 0.1 under a cap of 0.3", async () => {
    const ledger = createMemorySpendLedger();
    const cap = { capUsd: 0.3, period: "utc-day" } as const;
    const results = [];
    for (let i = 0; i < 3; i += 1)
      results.push(await ledger.reserve({ key: "k", costUsd: 0.1 }, cap));
    expect(results.map((r) => r.status)).toEqual(["reserved", "reserved", "reserved"]);
  });

  it("lets exactly the reservations that fit win when they race", async () => {
    const ledger = createMemorySpendLedger();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => ledger.reserve({ key: "voice", costUsd: 1 }, MONTH_CAP_10)),
    );
    expect(results.filter((r) => r.status === "reserved")).toHaveLength(10);
    expect(await ledger.spent("voice", "utc-month")).toBe(10);
  });

  it("refuses a cost or a cap that is not a finite non-negative number", async () => {
    const ledger = createMemorySpendLedger();
    await expect(ledger.reserve({ key: "voice", costUsd: -1 }, MONTH_CAP_10)).rejects.toThrow(
      RangeError,
    );
    await expect(
      ledger.reserve({ key: "voice", costUsd: Number.NaN }, MONTH_CAP_10),
    ).rejects.toThrow(RangeError);
    await expect(
      ledger.reserve({ key: "voice", costUsd: 1 }, { capUsd: Infinity, period: "utc-month" }),
    ).rejects.toThrow(RangeError);
    await expect(ledger.reserve({ key: "", costUsd: 1 }, MONTH_CAP_10)).rejects.toThrow(RangeError);
  });
});

describe("assertSpendInputs", () => {
  it("accepts a reservation every ledger can record", () => {
    expect(() => assertSpendInputs({ key: "voice", costUsd: 0 }, MONTH_CAP_10)).not.toThrow();
  });

  it.each([
    [{ key: "", costUsd: 1 }, MONTH_CAP_10, "spend key"],
    [{ key: "voice", costUsd: Number.NaN }, MONTH_CAP_10, "costUsd"],
    [{ key: "voice", costUsd: 1 }, { capUsd: -1, period: "utc-month" }, "capUsd"],
    [{ key: "voice", costUsd: 1 }, { capUsd: 1, period: "1w" }, "unknown spend period"],
  ])("refuses %j under %j, naming %s", (entry, cap, named) => {
    expect(() => assertSpendInputs(entry, cap as never)).toThrow(named);
  });
});

describe("reserveOrThrow", () => {
  it("returns the reservation when it fits", async () => {
    const reservation = await reserveOrThrow(
      createMemorySpendLedger(),
      { key: "voice", costUsd: 1 },
      MONTH_CAP_10,
    );
    expect(reservation).toMatchObject({ key: "voice", costUsd: 1 });
  });

  it("throws SpendCapExceededError with the code and the amounts when it does not", async () => {
    const ledger = createMemorySpendLedger();
    await ledger.reserve({ key: "voice", costUsd: 9 }, MONTH_CAP_10);
    const failure = await reserveOrThrow(ledger, { key: "voice", costUsd: 2 }, MONTH_CAP_10).catch(
      (err: unknown) => err,
    );
    expect(failure).toBeInstanceOf(SpendCapExceededError);
    expect(failure).toMatchObject({
      code: "spend_cap_exceeded",
      key: "voice",
      costUsd: 2,
      spentUsd: 9,
      capUsd: 10,
      period: "utc-month",
    });
  });
});

describe("spendGate", () => {
  it("answers a reservation id, or null over the cap", async () => {
    const ledger = createMemorySpendLedger();
    const gate = spendGate(ledger, { key: "voice", ...MONTH_CAP_10 });
    const id = await gate.reserve(10);
    expect(typeof id).toBe("string");
    expect(await gate.reserve(0.01)).toBeNull();

    await gate.release(id as string);
    expect(await ledger.spent("voice", "utc-month")).toBe(0);
  });

  it("records the tags it was given on every reservation", async () => {
    const reserved: unknown[] = [];
    const ledger = createMemorySpendLedger();
    const spy: typeof ledger = {
      ...ledger,
      reserve: (entry, cap) => {
        reserved.push(entry);
        return ledger.reserve(entry, cap);
      },
    };
    await spendGate(spy, { key: "voice", ...MONTH_CAP_10, tags: { project: "p1" } }).reserve(1);
    expect(reserved).toEqual([{ key: "voice", costUsd: 1, tags: { project: "p1" } }]);
  });

  it("caps createCachedSpeech from loopzero-sdk-tools/voice", async () => {
    const ledger = createMemorySpendLedger();
    const spend: SpendGate = spendGate(ledger, { key: "voice", capUsd: 0.5, period: "utc-month" });
    let calls = 0;
    const speech = createCachedSpeech({
      synthesize: async (): Promise<TimedSpeech> => {
        calls += 1;
        return {
          audio: new Uint8Array([1]),
          mimeType: "audio/mpeg",
          words: [],
          durationSeconds: 1,
        };
      },
      cache: createMemorySpeechCache(),
      identity: ["voice-1"],
      price: () => 0.2,
      spend,
    });

    expect((await speech.speakAll(["one", "two"])).status).toBe("spoken");
    expect(await speech.speakAll(["three", "four"])).toEqual({ status: "over_cap", costUsd: 0.4 });
    expect(calls).toBe(2);
    expect(await ledger.spent("voice", "utc-month")).toBeCloseTo(0.4, 9);
  });
});
