/** `persistence: { backend: "store", store }` keeps snapshots in a store the application owns. */
import { describe, expect, it } from "vitest";
import { ConfigurationError } from "../../src/errors.js";
import { __resetSnapshotStoresForTests } from "../../src/internal/workflow/snapshot-store.js";
import {
  fn,
  Workflow,
  type WorkflowHistoryEntry,
  type WorkflowSnapshot,
  type WorkflowSnapshotListing,
  type WorkflowSnapshotStore,
} from "../../src/workflow.js";

/** A store that serializes, as a database would, so nothing survives by reference. */
class SerializingStore implements WorkflowSnapshotStore {
  readonly rows = new Map<string, string>();
  readonly histories = new Map<string, string[]>();
  async save(snapshot: WorkflowSnapshot): Promise<void> {
    this.rows.set(snapshot.runId, JSON.stringify(snapshot));
  }
  async load(runId: string): Promise<WorkflowSnapshot | undefined> {
    const row = this.rows.get(runId);
    return row === undefined ? undefined : (JSON.parse(row) as WorkflowSnapshot);
  }
  async delete(runId: string): Promise<void> {
    this.rows.delete(runId);
  }
  async list(workflowName?: string): Promise<ReadonlyArray<WorkflowSnapshotListing>> {
    return [...this.rows.values()]
      .map((row) => JSON.parse(row) as WorkflowSnapshot)
      .filter((s) => workflowName === undefined || s.workflowName === workflowName)
      .map((s) => ({
        runId: s.runId,
        workflowName: s.workflowName,
        suspendedAt: s.suspendedAt,
        status: s.status ?? "suspended",
        currentStepId: s.currentStepId,
      }));
  }
  async appendHistory(entry: WorkflowHistoryEntry): Promise<void> {
    const list = this.histories.get(entry.runId) ?? [];
    list.push(JSON.stringify(entry));
    this.histories.set(entry.runId, list);
  }
  async history(runId: string): Promise<ReadonlyArray<WorkflowHistoryEntry>> {
    return (this.histories.get(runId) ?? []).map((raw) => JSON.parse(raw) as WorkflowHistoryEntry);
  }
}

function approvalFlow(store: WorkflowSnapshotStore) {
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

describe("workflow persistence in an application store", () => {
  it("suspended workflow resumes from the store after the process forgets it", async () => {
    const store = new SerializingStore();
    const first = await approvalFlow(store).run(undefined);
    expect(first.status).toBe("suspended");
    expect(store.rows.has(first.id)).toBe(true);

    __resetSnapshotStoresForTests();
    const resumed = await Workflow.resume<string>({
      runId: first.id,
      workflow: approvalFlow(store),
      payload: { approved: true },
    });

    expect(resumed.status).toBe("completed");
    expect(resumed.output).toContain("approved");
    expect(store.rows.has(first.id)).toBe(false);
  });

  it("refuses backend store without a store at Workflow.create", () => {
    expect(() => Workflow.create({ name: "no-store", persistence: { backend: "store" } })).toThrow(
      ConfigurationError,
    );
  });
});
