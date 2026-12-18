/**
 * Delivery assembly and the narration mix are on `loopzero-sdk-tools/media`, off the root barrel:
 * they run ffmpeg and a few seconds of DSP that an app running file and shell tools never calls.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import * as Barrel from "../src/index.js";
import * as MediaEntry from "../src/media.js";

const NAMES = [
  "assembleDelivery",
  "disableSubtitleTrack",
  "MediaDeliveryError",
  "mixNarration",
  "NarrationMixError",
  "probeDelivery",
] as const;

describe("loopzero-sdk-tools/media", () => {
  it("exports delivery assembly, its probe and the narration mix", () => {
    for (const name of NAMES) expect(MediaEntry, name).toHaveProperty(name);
  });

  it("keeps them off the root barrel", () => {
    expect(NAMES.filter((name) => name in Barrel)).toEqual([]);
  });

  it("is a published sub-path with ESM and CJS types", () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8")) as {
      exports: Record<string, { import: { types: string }; require: { types: string } }>;
    };
    expect(pkg.exports["./media"]?.import.types).toBe("./dist/media.d.ts");
    expect(pkg.exports["./media"]?.require.types).toBe("./dist/media.d.cts");
  });
});
