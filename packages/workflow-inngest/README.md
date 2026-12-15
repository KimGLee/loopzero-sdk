# loopzero-workflow-inngest

Runs a [`loopzero-sdk`](../sdk) workflow on [Inngest](https://www.inngest.com). The workflow is the
one you already have: `run` and `resume` return the same `WorkflowRun` as the SDK's own engine, and
Inngest calls each step, repeats one whose process died and waits out the sleeps.

## Install

```bash
pnpm add loopzero-workflow-inngest loopzero-sdk inngest
```

## Use

```ts
import { Inngest } from "inngest";
import { createServer } from "inngest/node";
import { PostgresWorkflowSnapshotStore } from "loopzero-storage-postgres";
import { onInngest } from "loopzero-workflow-inngest";
import { publishing } from "./workflows.js";

const client = new Inngest({ id: "my-app" });
const store = new PostgresWorkflowSnapshotStore({ connectionString: process.env.DATABASE_URL });
const inngest = onInngest(publishing, { client, store });

// Serve the function beside your own, with any of Inngest's handlers.
createServer({ client, functions: [inngest.fn] }).listen(3000);

const run = await inngest.run("news"); // answers when the run suspends or ends
if (run.status === "suspended") {
  await inngest.resume({ runId: run.id, payload: { approved: true } });
}
```

The `store` is where the function records how a run stands, because Inngest has no call that answers
that. The process that calls `run` and the one that serves the function have to share it. Any
`WorkflowSnapshotStore` works; only `appendHistory` and `history` are used.

Errors are the SDK's: `WorkflowAlreadyRunningError` for a run id in progress,
`WorkflowSnapshotNotFoundError` for a run that is not suspended, and `WorkflowResumePayloadError` for
a payload the step does not take, after which the run is still suspended. Aborting the `signal` of
either call cancels the run.

## What to know

- Each top-level step is one Inngest step. A step that throws follows its own `retry` policy and then
  ends the run as `failed`. `retries` (default 3) is how often Inngest repeats a step that could not
  be carried out, such as one whose process died, so give a side effect an idempotency key such as
  `ctx.runId` with the step id. When Inngest gives up, the run ends as `failed`.
- Inngest waits at least one second in a sleep.
- A cancel takes effect between steps: the step under way ends first, and no other one starts.
- The input, the output of each step and the state travel through Inngest as JSON, inside its limits
  on the size of an event and of a step's output. Pass a reference to anything larger.
- The workflow's `persistence` is not used, and `rerunFrom()`, `recover()`, `listRuns()` and
  `stream()` do not see these runs. Use Inngest's dashboard.
- Changing the steps of a workflow while runs are suspended has the limits it has on the default
  engine: a step that a run stopped at has to keep its id.

## Tests

The suite runs against Inngest's development server, which it downloads from its GitHub release the first
time and checks against a pinned digest.
