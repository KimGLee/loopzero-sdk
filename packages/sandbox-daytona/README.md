# loopzero-sandbox-daytona

Runs the commands of a [`loopzero-sdk`](https://www.npmjs.com/package/loopzero-sdk) agent in a [Daytona](https://www.daytona.io) sandbox, and
comes back to it by id.

```bash
npm install loopzero-sandbox-daytona loopzero-sdk loopzero-sdk-tools @daytona/sdk
```

```ts
import { Daytona } from "@daytona/sdk";
import { connectDaytonaSandbox } from "loopzero-sandbox-daytona";
import { Agent } from "loopzero-sdk";
import { createShellTool } from "loopzero-sdk-tools";

const sandbox = await connectDaytonaSandbox({
  client: new Daytona({ apiKey: process.env.DAYTONA_API_KEY }).v2,
  image: "node:24",
});

const agent = await Agent.create({
  model: { id: "anthropic/claude-sonnet-5-5" },
  tools: [createShellTool({ projectRoot: "/tmp", sandbox })],
});
```

`image` and `create` describe a new sandbox, with the options of `client.create` in the Daytona SDK.

`projectRoot` is a path inside the sandbox. `createGitDiffTool` and `createGitStatusTool` take `sandbox` too.
The file tools work on this computer's disk, not the sandbox's: have the agent use the shell for files there.

## Coming back to a sandbox

Keep `sandbox.sandboxId` and pass it as `sandboxId` next time. A stopped sandbox is started again. When the
sandbox no longer exists, a new one is created without the old files; with `reattach: "required"` the call
throws `SandboxReattachError` and creates nothing.

`dispose()` destroys the sandbox and everything in it. To come back later, do not call it.

## Checks

The suite runs against a local stand-in typed by `@daytona/sdk`. It has not been tried with a Daytona account.
