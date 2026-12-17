import { defineConfig } from "tsup";

export default defineConfig({
  // `spend` is its own entry because it loads the optional peer `loopzero-sdk-budget` at runtime.
  entry: { index: "src/index.ts", spend: "src/spend.ts" },
  format: ["esm", "cjs"],
  // Declarations come from TypeScript 7 (tools/declaration-emit/emit.mjs), not from tsup.
  dts: false,
  sourcemap: true,
  clean: true,
  treeshake: true,
  // Two entries share the store base and the error classes. Without splitting each entry would
  // inline its own copy, and `PostgresStorageError` thrown by `/spend` would fail `instanceof`
  // against the class imported from the main entry (the reason `loopzero-sdk` splits too).
  splitting: true,
  outDir: "dist",
  target: "node22",
  platform: "node",
  external: ["loopzero-sdk", "loopzero-sdk-budget", "pg"],
});
