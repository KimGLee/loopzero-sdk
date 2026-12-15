# loopzero-sandbox-vercel

Runs the commands of a [`loopzero-sdk`](https://www.npmjs.com/package/loopzero-sdk) agent in a [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox), and
comes back to it by id.

```bash
npm install loopzero-sandbox-vercel loopzero-sdk loopzero-sdk-tools @vercel/sandbox
```

```ts
import { Sandbox } from "@vercel/sandbox";
import { connectVercelSandbox } from "loopzero-sandbox-vercel";
import { Agent } from "loopzero-sdk";
import { createShellTool } from "loopzero-sdk-tools";

const sandbox = await connectVercelSandbox({
  create: () => Sandbox.create({ timeout: 60 * 60_000 }),
  get: (name) => Sandbox.get({ name }),
});

const agent = await Agent.create({
  model: { id: "anthropic/claude-sonnet-5-5" },
  tools: [createShellTool({ projectRoot: "/vercel/sandbox", sandbox })],
});
```

`create` and `get` are yours, with any option `@vercel/sandbox` takes. Without a `token`, `teamId` and
`projectId` in both, it reads the OIDC token of the linked project. Commands start in `/vercel/sandbox`.

`projectRoot` is a path inside the sandbox. `createGitDiffTool` and `createGitStatusTool` take `sandbox` too.
The file tools work on this computer's disk, not the sandbox's: have the agent use the shell for files there.

## Coming back to a sandbox

Keep `sandbox.sandboxId` and pass it as `sandboxId` next time. The id is the sandbox's name on Vercel, and a
stopped one is resumed. When the sandbox no longer exists, a new one is created without the old files; with
`reattach: "required"` the call throws `SandboxReattachError` and creates nothing.

`dispose()` destroys the sandbox and everything in it. To come back later, do not call it.

## Checks

The suite runs against a local stand-in typed by `@vercel/sandbox`. It has not been tried with a Vercel account.
