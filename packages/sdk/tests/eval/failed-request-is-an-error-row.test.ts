import { expect, it } from "vitest";
import { Eval } from "../../src/eval.js";
import { startScriptedModelServer } from "../../src/testing/index.js";
import { createTempWorkspace } from "../helpers/temp-workspace.js";

it("records a failed model request as an error row and does not score it", async () => {
  const workspace = await createTempWorkspace();
  const server = await startScriptedModelServer({ steps: [{ error: { status: 400 } }] });
  let scored = 0;
  try {
    const report = await (
      await Eval.create({
        name: "failed-request",
        dataset: [{ input: "hi" }],
        scorers: [
          {
            name: "accepts-anything",
            score: () => {
              scored += 1;
              return { score: 1 };
            },
          },
        ],
        agent: { apiKey: "local", model: server.model, local: { cwd: workspace.cwd } },
      })
    ).run();

    expect(report.aggregate).toMatchObject({ errorRows: 1, meanScore: 0 });
    expect(report.rows[0]?.error).toContain("400");
    expect(scored).toBe(0);
  } finally {
    await server.close();
    await workspace.cleanup();
  }
});
