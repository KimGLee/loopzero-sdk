# loopzero-workflow-temporal

Runs a [`loopzero-sdk`](../sdk) workflow on [Temporal](https://temporal.io). The workflow is the one
you already have: `run` and `resume` return the same `WorkflowRun` as the SDK's own engine, and
Temporal keeps the run, repeats a step whose worker died and waits out the sleeps.

## Install

```bash
pnpm add loopzero-workflow-temporal loopzero-sdk
pnpm add @temporalio/activity @temporalio/client @temporalio/common @temporalio/workflow @temporalio/worker
```

Temporal runs with Workflow Update enabled, as the development server (`temporal server start-dev`)
and Temporal Cloud have it.

## The worker

```ts
import { Worker } from "@temporalio/worker";
import { createTemporalActivities, temporalWorkflowsPath } from "loopzero-workflow-temporal";
import { publishing } from "./workflows.js";

const worker = await Worker.create({
  taskQueue: "agents",
  workflowsPath: temporalWorkflowsPath,
  activities: createTemporalActivities([publishing]),
});
await worker.run();
```

Register every workflow whose runs the task queue carries. A step of one the worker does not know is
retried until a worker that has it takes it.

A worker with Temporal workflows of its own keeps its workflows file and adds this line to it:

```ts
export * from "loopzero-workflow-temporal/workflows";
```

## Run and resume

```ts
import { Client } from "@temporalio/client";
import { onTemporal } from "loopzero-workflow-temporal";
import { publishing } from "./workflows.js";

const temporal = onTemporal(publishing, { client: new Client(), taskQueue: "agents" });

const run = await temporal.run("news"); // answers when the run suspends or ends
if (run.status === "suspended") {
  await temporal.resume({ runId: run.id, payload: { approved: true } });
}
```

The run id is the Temporal workflow id. Errors are the SDK's: `WorkflowAlreadyRunningError` for a run
id in progress, `WorkflowSnapshotNotFoundError` for a run that is not suspended, and
`WorkflowResumePayloadError` for a payload the step does not take, after which the run is still
suspended. Aborting the `signal` of either call cancels the run.

## What to know

- Each top-level step is one Temporal activity. A step that throws follows its own `retry` policy and
  then ends the run as `failed`. Temporal repeats a step only when its worker stopped, so give a side
  effect an idempotency key such as `ctx.runId` with the step id.
- `stepTimeoutMs` (default one hour) is the longest a step may take, its retries included, and
  `heartbeatTimeoutMs` (default 10000) how long a worker may be silent before its step goes to
  another one. Raise the first for an agent that works longer.
- The input, the output of each step and the state travel through Temporal as JSON, inside its limit
  on the size of a payload (2 MB by default). Pass a reference to anything larger.
- The workflow's `persistence` is not used, and `history()`, `rerunFrom()`, `recover()`, `listRuns()`
  and `stream()` do not see these runs. Use Temporal's UI and API.
- Changing the steps of a workflow while runs are suspended has the limits it has on the default
  engine: a step that a run stopped at has to keep its id.
