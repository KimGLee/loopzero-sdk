/** Run a `loopzero-sdk` workflow on Temporal. */

import { fileURLToPath } from "node:url";

export { type AnyWorkflow, createTemporalActivities } from "./activities.js";
export { onTemporal, type TemporalWorkflowOptions } from "./client.js";
export type {
  AdvanceArgs,
  LoopZeroActivities,
  LoopZeroWorkflowArgs,
  TemporalStepOptions,
} from "./protocol.js";

/**
 * `workflowsPath` for a worker that runs only LoopZero workflows. A worker with Temporal workflows of
 * its own re-exports `loopzero-workflow-temporal/workflows` from its workflows file instead.
 */
export const temporalWorkflowsPath: string = fileURLToPath(
  new URL("./workflows.js", import.meta.url),
);
