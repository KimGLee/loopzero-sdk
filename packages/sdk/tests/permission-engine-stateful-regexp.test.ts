import { describe, expect, it } from "vitest";

import { PermissionEngine } from "../src/permission-engine.js";

describe("PermissionEngine with a global or sticky tool pattern", () => {
  it.each([
    /read|write/g,
    /^read_/g,
    /^read_/y,
    /^read_/,
  ])("gives %s the same verdict on every call", (tool) => {
    const engine = new PermissionEngine([{ tool, action: "deny" }]);

    const verdicts = Array.from({ length: 6 }, () => engine.evaluate("read_write_file"));

    expect(verdicts).toEqual(Array(6).fill("deny"));
  });

  it("matches from the start even when the caller has used the pattern before", () => {
    const tool = /^read_/g;
    tool.test("read_file");

    expect(new PermissionEngine([{ tool, action: "deny" }]).evaluate("read_file")).toBe("deny");
  });
});
