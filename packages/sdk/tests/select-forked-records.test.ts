import { describe, expect, it } from "vitest";

import { SessionForkError, type SessionRecord, selectForkedRecords } from "../src/index.js";

function turn(uuid: string, parentUuid: string | null, timestamp: string): SessionRecord {
  return {
    type: "user",
    uuid,
    parentUuid,
    sessionId: "source",
    timestamp,
    message: { role: "user", content: [{ type: "text", text: uuid }] },
  };
}

function boundary(uuid: string, timestamp: string): SessionRecord {
  return {
    type: "system",
    subtype: "compact_boundary",
    uuid,
    parentUuid: null,
    sessionId: "source",
    timestamp,
  } as SessionRecord;
}

const CHAIN: readonly SessionRecord[] = [
  turn("a", null, "2026-12-01T00:00:00.000Z"),
  turn("b", "a", "2026-12-02T00:00:00.000Z"),
  turn("c", "b", "2026-12-03T00:00:00.000Z"),
  turn("d", "c", "2026-12-04T00:00:00.000Z"),
];

const ids = (records: readonly SessionRecord[]): string[] => records.map((r) => r.uuid);
const links = (records: readonly SessionRecord[]): Array<[string, string | null]> =>
  records.map((r) => [r.uuid, r.parentUuid]);

describe("selectForkedRecords", () => {
  it("copies the whole source when no option is given", () => {
    expect(selectForkedRecords(CHAIN)).toEqual(CHAIN);
  });

  it("keeps the records before beforeRecordIndex, like forkTranscript", () => {
    expect(ids(selectForkedRecords(CHAIN, { beforeRecordIndex: 3 }))).toEqual(["a", "b", "c"]);
  });

  it("starts at the last compaction boundary when sinceLastCompaction is set", () => {
    const records = [
      ...CHAIN.slice(0, 2),
      boundary("k1", "2026-12-02T12:00:00.000Z"),
      turn("c", "k1", "2026-12-03T00:00:00.000Z"),
      boundary("k2", "2026-12-03T12:00:00.000Z"),
      turn("d", "k2", "2026-12-04T00:00:00.000Z"),
    ];

    expect(ids(selectForkedRecords(records, { sinceLastCompaction: true }))).toEqual(["k2", "d"]);
  });

  it("keeps records whose timestamp is in [since, until)", () => {
    const kept = selectForkedRecords(CHAIN, {
      filter: { since: "2026-12-02T00:00:00.000Z", until: "2026-12-04T00:00:00.000Z" },
    });

    expect(links(kept)).toEqual([
      ["b", null],
      ["c", "b"],
    ]);
  });

  it("links a kept record to its nearest kept ancestor when its parent was dropped", () => {
    const kept = selectForkedRecords(CHAIN, { filter: { recordIds: ["a", "d"] } });

    expect(links(kept)).toEqual([
      ["a", null],
      ["d", "a"],
    ]);
  });

  it("does not change the records it was given", () => {
    const source = structuredClone(CHAIN) as SessionRecord[];

    selectForkedRecords(source, { filter: { recordIds: ["a", "d"] } });

    expect(source).toEqual(CHAIN);
  });

  it("refuses a beforeRecordIndex that is not a non-negative integer", () => {
    const refusal = (() => {
      try {
        selectForkedRecords(CHAIN, { beforeRecordIndex: -1 });
      } catch (error) {
        return error;
      }
      return undefined;
    })();

    expect(refusal).toBeInstanceOf(SessionForkError);
    expect((refusal as SessionForkError).code).toBe("session_fork_invalid_options");
  });

  it("refuses a since that is not a timestamp", () => {
    expect(() => selectForkedRecords(CHAIN, { filter: { since: "yesterday" } })).toThrow(
      /filter\.since must be an ISO-8601 timestamp, got "yesterday"/,
    );
  });
});
