import { defineConfig } from "vitest/config";
import { EvalReporter } from "../../../../src/eval/vitest.js";

const outputFile = process.env.EVAL_SCORES_FILE;

export default defineConfig({
  test: {
    include: ["scores.check.ts"],
    reporters: ["default", new EvalReporter(outputFile === undefined ? {} : { outputFile })],
  },
});
