# loopzero-sandbox-modal

Runs the commands of a [`loopzero-sdk`](https://www.npmjs.com/package/loopzero-sdk) agent in a [Modal](https://modal.com) Sandbox, and
comes back to it by id.

```bash
npm install loopzero-sandbox-modal loopzero-sdk loopzero-sdk-tools modal
```

```ts
import { ModalClient } from "modal";
import { connectModalSandbox } from "loopzero-sandbox-modal";
import { Agent } from "loopzero-sdk";
import { createShellTool } from "loopzero-sdk-tools";

const modal = new ModalClient();
const app = await modal.apps.fromName("agents", { createIfMissing: true });
const image = modal.images.fromRegistry("node:24");

const sandbox = await connectModalSandbox({
  create: () => modal.sandboxes.create(app, image, { timeoutMs: 60 * 60_000 }),
  fromId: (id) => modal.sandboxes.fromId(id),
});

const agent = await Agent.create({
  model: { id: "anthropic/claude-sonnet-5-5" },
  tools: [createShellTool({ projectRoot: "/tmp", sandbox })],
});
```

`create` is yours, with any option `modal` takes. Modal ends a sandbox after 5 minutes unless `timeoutMs`
says otherwise, whether or not a command is running.

`projectRoot` is a path inside the sandbox. `createGitDiffTool` and `createGitStatusTool` take `sandbox` too.
The file tools work on this computer's disk, not the sandbox's: have the agent use the shell for files there.

## Coming back to a sandbox

Keep `sandbox.sandboxId` and pass it as `sandboxId` next time. It has to be running: Modal does not start an
ended sandbox again. When the sandbox no longer exists, a new one is created without the old files; with
`reattach: "required"` the call throws `SandboxReattachError` and creates nothing.

`dispose()` destroys the sandbox and everything in it. To come back later, do not call it.

## Checks

The suite runs against a local stand-in typed by `modal`. It has not been tried with a Modal account.
