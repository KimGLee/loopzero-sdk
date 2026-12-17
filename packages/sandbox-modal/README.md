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

## A sandbox for one job

`withEphemeralModalSandbox` creates a sandbox from an image you declare in TypeScript, hands it to your
function and terminates it when the function returns, when it throws, and at once when `signal` aborts:

```ts
import { ModalClient } from "modal";
import { withEphemeralModalSandbox } from "loopzero-sandbox-modal";

const film = await withEphemeralModalSandbox(
  {
    app: "studio",
    image: { from: "python:3.12-slim", commands: ["RUN apt-get update && apt-get install -y ffmpeg"] },
    cpu: 8,
    memoryMiB: 16_384,
    lifetimeMs: 60 * 60_000,
    network: { allowDomains: ["api.openai.com"] },
  },
  async (sandbox) => {
    await sandbox.execute("python3 render.py", { timeoutMs: 45 * 60_000 });
    return sandbox.readFileBytes("film.mp4");
  },
  { client: new ModalClient(), signal },
);
```

The package never reads a token: pass a client that is already authenticated. `lifetimeMs` is required,
since Modal's default is 5 minutes, and it is also what ends the sandbox if your process dies first.
The network is `"blocked"` unless you pass `{ allowDomains }` or `"open"`. `gpu` takes a name such as
`"T4"` or `"A100-80GB:2"`, or a list in order of preference. `secrets` and `volumes` name Secrets and
Volumes that already exist on Modal. Two jobs that share state, such as a login kept on a volume, can
pass `lock: { acquire, key }`, and jobs with the same key run one at a time.

`readFileBytes` returns a file's bytes unchanged and `executeStreaming` hands over stdout lines while the
command runs. Both work on any sandbox from this package, not only an ephemeral one. Modal's own read limit
is reported as `SandboxFileTooLargeError`. To stop a streaming command on abort, the driver records its pid
in `/tmp` and kills that process group with a second command, since `modal` has no call that stops a single
command.

## Calling a published Function

`callModalFunction` spawns a Function deployed with `modal deploy`, waits up to `timeoutMs` and returns the
answer your `parse` accepts. It cancels the call on abort and past the deadline. A failed call, a timeout and
an answer `parse` refuses throw `ModalCallError` with `code` `modal_call_failed`, `modal_call_timeout` and
`modal_call_invalid_response`.

```ts
const result = await callModalFunction({
  client, app: "studio", fn: "make_film", input: job, timeoutMs: 60 * 60_000, parse: (raw) => schema.parse(raw),
});
```

## Checks

The suite runs against a local stand-in typed by `modal`. It has not been tried with a Modal account.
`tests/live.test.ts` creates a real sandbox and runs only when `MODAL_TOKEN_ID` is set; it has not run yet.
