import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", lancedb: "src/lancedb.ts" },
  format: ["esm", "cjs"],
  // Declarations come from TypeScript 7 (tools/declaration-emit/emit.mjs), not from tsup.
  dts: false,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  outDir: "dist",
  target: "node22",
  platform: "node",
  external: ["@lancedb/lancedb", "zod", /^loopzero-/],
});
