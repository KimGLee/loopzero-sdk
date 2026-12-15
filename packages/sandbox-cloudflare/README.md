# loopzero-sandbox-cloudflare

Runs the commands of a [`loopzero-sdk`](https://www.npmjs.com/package/loopzero-sdk) agent in a
[Cloudflare container](https://developers.cloudflare.com/containers/), and comes back to it by id.

Only a Worker can reach a container, so the package has two halves: a handler for a Worker you deploy, and a
client for the server your agent runs on.

```bash
npm install loopzero-sandbox-cloudflare loopzero-sdk loopzero-sdk-tools
```

## The Worker

```ts
import { DurableObject } from "cloudflare:workers";
import { routeSandboxRequest, serveSandbox } from "loopzero-sandbox-cloudflare/worker";

export class Sandbox extends DurableObject<Env> {
  fetch(request: Request) {
    return serveSandbox(this.ctx.container!, request, {
      start: { enableInternet: false },
      idleMs: 30 * 60_000,
    });
  }
}

export default {
  fetch: (request: Request, env: Env) =>
    routeSandboxRequest(request, { namespace: env.SANDBOX, token: env.SANDBOX_TOKEN }),
};
```

```jsonc
// wrangler.jsonc
{
  "name": "agent-sandbox",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-01",
  "containers": [{ "class_name": "Sandbox", "image": "./Dockerfile", "max_instances": 10 }],
  "durable_objects": { "bindings": [{ "name": "SANDBOX", "class_name": "Sandbox" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Sandbox"] }]
}
```

The image needs `sh` and a main process that stays up, such as `CMD ["sleep", "infinity"]`. Store the token
with `wrangler secret put SANDBOX_TOKEN`: whoever has it can run any command in your containers. A request
without it gets a 401 and starts nothing.

## The agent

```ts
import { connectCloudflareSandbox } from "loopzero-sandbox-cloudflare";
import { Agent } from "loopzero-sdk";
import { createShellTool } from "loopzero-sdk-tools";

const sandbox = await connectCloudflareSandbox({
  url: "https://agent-sandbox.example.workers.dev",
  token: process.env.SANDBOX_TOKEN ?? "",
});

const agent = await Agent.create({
  model: { id: "anthropic/claude-sonnet-5-5" },
  tools: [createShellTool({ projectRoot: "/tmp", sandbox })],
});
```

`projectRoot` is a path inside the sandbox. `createGitDiffTool` and `createGitStatusTool` take `sandbox` too.
The file tools work on this computer's disk, not the sandbox's: have the agent use the shell for files there.

## Coming back to a sandbox

Keep `sandbox.sandboxId` and pass it as `sandboxId` next time. It has to be running: a container that went
idle and stopped has lost its disk. When the sandbox no longer exists, a new one is created without the old
files; with `reattach: "required"` the call throws `SandboxReattachError` and creates nothing.

`dispose()` destroys the sandbox and everything in it. To come back later, do not call it.

## Checks

The suite ran against a container of the local `wrangler dev` (Alpine 3.22), nine cases out of nine, and runs in
CI against a local stand-in. To run it on yours, set `CLOUDFLARE_SANDBOX_URL` and `CLOUDFLARE_SANDBOX_TOKEN`
and run `vitest`. It has not been tried on a deployed Worker.

A command keeps at most 16 MiB of each output stream. When one runs past its limit its shell is killed; a
process it left in the background keeps running until the container stops.
