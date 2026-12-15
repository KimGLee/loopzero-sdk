import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    observational: "src/observational.ts",
  },
  format: ["esm", "cjs"],
  // DTS emitted by tsc via build:types script (tsup DTS rollup silently
  // drops declarations that reference native modules like better-sqlite3).
  dts: false,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  outDir: "dist",
  target: "node22",
  platform: "node",
  // EC-2 absorbed (SDK 2.0 plan T3.1): mark loopzero-* as external so
  // tsup does NOT bundle a copy of sdk-core (Agent, Plugin foundation,
  // persistence primitives, MemoryProvider contract) inside sdk-memory's
  // dist. Without this regex, the split's bundle-size win evaporates.
  // Native deps (better-sqlite3, vectordb) must also be external so
  // tsup's DTS rollup doesn't silently drop declarations that reference
  // their types.
  external: [/^loopzero-/, "better-sqlite3", "vectordb"],
  outExtension({ format }) {
    return { js: format === "esm" ? ".js" : ".cjs" };
  },
});
