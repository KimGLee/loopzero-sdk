/** `PostgresWorkflowSnapshotStore` against a real PostgreSQL, driven by real workflows. */
import { fn, Workflow } from "loopzero-sdk/workflow";
import { afterAll, describe, expect, it } from "vitest";

import { PostgresStorageError, PostgresWorkflowSnapshotStore } from "../src/index.js";
import {
  dropCreatedSchemas,
  freshSchemaName,
  NO_PG,
  PG_URL,
  UNREACHABLE_URL,
} from "./_postgres.js";

afterAll(dropCreatedSchemas);

function storeIn(schemaName: string): PostgresWorkflowSnapshotStore {
  return new PostgresWorkflowSnapshotStore({ connectionString: PG_URL, schemaName });
}

function approvalFlow(store: PostgresWorkflowSnapshotStore) {
  return Workflow.create({ name: "approval", persistence: { backend: "store", store } })
    .then(fn("draft", async () => "draft-done"))
    .then(
      fn<unknown, string>("approve", async (_input, ctx) => {
        await ctx.suspend({ awaiting: "approval" });
        return "never";
      }),
    )
    .then(fn<unknown, string>("publish", async (input) => `published ${JSON.stringify(input)}`))
    .commit();
}

describe.skipIf(NO_PG)("PostgresWorkflowSnapshotStore against a real PostgreSQL", () => {
  it("suspended workflow resumes from postgres after the executor is recreated", async () => {
    const schema = freshSchemaName("workflows");
    const before = storeIn(schema);
    const first = await approvalFlow(before).run(undefined);
    expect(first.status).toBe("suspended");
    await before.dispose();

    const after = storeIn(schema);
    try {
      expect((await after.list("approval")).map((l) => l.runId)).toEqual([first.id]);
      const resumed = await Workflow.resume<string>({
        runId: first.id,
        workflow: approvalFlow(after),
        payload: { approved: true },
      });
      expect(resumed.status).toBe("completed");
      expect(resumed.output).toContain("approved");
      expect(await after.load(first.id)).toBeUndefined();
    } finally {
      await after.dispose();
    }
  });

  it("keeps the run input on the first history entry only", async () => {
    const store = storeIn(freshSchemaName("workflow_history"));
    try {
      const entry = {
        runId: "r1",
        workflowName: "w",
        stepId: "a",
        output: 1,
        at: 1,
        runInput: "in",
      };
      await store.appendHistory(entry);
      await store.appendHistory({ ...entry, stepId: "b", output: 2, at: 2 });
      const history = await store.history("r1");
      expect(history.map((h) => [h.stepId, h.runInput])).toEqual([
        ["a", "in"],
        ["b", undefined],
      ]);
    } finally {
      await store.dispose();
    }
  });
});

describe("PostgresWorkflowSnapshotStore without a database", () => {
  it("rejects a load it cannot run with a PostgresStorageError", async () => {
    const store = new PostgresWorkflowSnapshotStore({ connectionString: UNREACHABLE_URL });
    try {
      await expect(store.load("r1")).rejects.toBeInstanceOf(PostgresStorageError);
    } finally {
      await store.dispose();
    }
  });
});
