import { spawnSync } from "node:child_process";
import { defineConfig } from "tsup";

const entry = {
  index: "src/index.ts",
  // Own entry, not the barrel: `dist/index.js` has a gzip budget (.bundle-budget.json).
  "extract-document": "src/extract-document-entry.ts",
  "read-pdf": "src/read-pdf-entry.ts",
  "github-link-preview": "src/github-link-preview-entry.ts",
  github: "src/github.ts",
  huggingface: "src/huggingface.ts",
  "screenshot-logbook": "src/screenshot-logbook-entry.ts",
  "structured-output": "src/structured-output-entry.ts",
  "web-search-adapters": "src/web-search-adapters.ts",
  goal: "src/goal-entry.ts",
  secrets: "src/secrets-entry.ts",
  "xai-code-execution": "src/xai-code-execution.ts",
  voice: "src/voice.ts",
  "web-fetch-readable": "src/web-fetch-readable.ts",
  "media-generation": "src/media-generation.ts",
  media: "src/media.ts",
  computer: "src/computer.ts",
};

export default defineConfig({
  entry,
  format: ["esm", "cjs"],
  // Declarations come from TypeScript 7 (tools/declaration-emit/emit.mjs), not from tsup. Seven
  // entries publish a narrower `*-entry.ts` beside a module of the entry's own name, so tsc writes
  // into `dist/types` and the emitter gives each entry a `dist/<name>.d.ts` that re-exports it.
  dts: false,
  async onSuccess() {
    const args = Object.entries(entry).map(([name, source]) => `--entry=${name}=${source}`);
    const emit = spawnSync(process.execPath, ["../../tools/declaration-emit/emit.mjs", ...args], {
      stdio: "inherit",
    });
    if (emit.status !== 0) {
      throw new Error(`declaration emit failed (status ${emit.status ?? emit.signal})`);
    }
  },
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  outDir: "dist",
  target: "node22",
  platform: "node",
  // EC-2 absorbed (SDK 2.0 plan T5.1): mark loopzero-* + optional peers as
  // external. Without `^loopzero-` regex, tsup bundles a copy of sdk-core
  // primitives (defineTool, CustomTool types) into sdk-tools/dist.
  external: [/^loopzero-/, "zod", "simple-git", "vitest"],
  outExtension({ format }) {
    return { js: format === "esm" ? ".js" : ".cjs" };
  },
});
