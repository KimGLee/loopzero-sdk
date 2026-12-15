# loopzero-agent-adapters

Use an agent written with the [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview) or
the [OpenAI Agents SDK](https://openai.github.io/openai-agents-js/) as a tool of a
[`loopzero-sdk`](https://www.npmjs.com/package/loopzero-sdk) agent.

```bash
npm install loopzero-agent-adapters loopzero-sdk @anthropic-ai/claude-agent-sdk
npm install loopzero-agent-adapters loopzero-sdk @openai/agents
```

Install the SDK you use. The other one is not needed.

With npm, `loopzero-memory-mem0` and the Claude Agent SDK ask for different versions of `@anthropic-ai/sdk`.
To have both in one project, add this to its `package.json`:

```json
{ "overrides": { "mem0ai": { "@anthropic-ai/sdk": ">=0.93.0" } } }
```

## Claude

```ts
import { createClaudeAgentTool } from "loopzero-agent-adapters/claude";
import { Agent } from "loopzero-sdk";

const coder = createClaudeAgentTool({
  name: "coder",
  description: "Fixes a bug in the repository. Say what is wrong and where.",
  options: { cwd: "/srv/repo", maxTurns: 30, allowedTools: ["Read", "Grep"] },
  onPermissionRequest: async ({ toolName, input, threadId }) =>
    (await askOwner(threadId, toolName, input)) || { allow: false, message: "The owner said no." },
});

const agent = await Agent.create({ model: { id: "openai/gpt-5.2" }, tools: [coder] });
```

`options` are those of the Claude Agent SDK, less the ones this tool decides (`resume`, `canUseTool` and
the like). It needs an Anthropic API key, in `apiKey` or `ANTHROPIC_API_KEY`, or one of Claude Code's
cloud switches such as `CLAUDE_CODE_USE_BEDROCK`. `CLAUDE_CODE_OAUTH_TOKEN` is taken out of its environment.

The settings files of the computer (`~/.claude/settings.json`, the project's `.claude/`) are not read,
because an allow rule in them would answer before you do. Set `options.settingSources` to read them.

## OpenAI

```ts
import { Agent as OpenAIAgent, tool } from "@openai/agents";
import { createOpenAIAgentTool } from "loopzero-agent-adapters/openai";

const mailer = createOpenAIAgentTool({
  name: "mailer",
  description: "Writes and sends an email.",
  agent: new OpenAIAgent({ name: "mailer", tools: [tool({ ...sendEmail, needsApproval: true })] }),
  onPermissionRequest: ({ toolName }) => toolName === "send_email",
});
```

Pass `runner` to choose the model provider or the tracing of the OpenAI Agents SDK, which is on by default
there.

## Claude Code and Codex on this machine

`loopzero-agent-adapters/cli` runs the `claude` and `codex` commands already installed and logged in on the
machine. It needs neither of the SDKs above and takes no key: each tool uses the login its user gave it.

```ts
import { runClaudeCode, runCodex } from "loopzero-agent-adapters/cli";

const env = { PATH: process.env.PATH!, HOME: process.env.HOME! };

await runClaudeCode({
  prompt: "Fix the broken example in docs/memory.md.",
  cwd: "/srv/repo",
  env,
  allowedTools: ["Read", "Grep", "Edit"],
});

const review = await runCodex({
  prompt: "Compare docs/memory.md with the code. Is every claim true?",
  cwd: "/srv/repo",
  env,
  schema: {
    type: "object",
    properties: { approved: { type: "boolean" }, reason: { type: "string" } },
    required: ["approved", "reason"],
    additionalProperties: false,
  },
});
console.log(review.output); // { approved: true, reason: "..." }
```

- The process gets only the `env` you pass.
- Nobody is there to answer a permission question. Claude is refused any tool outside `allowedTools` that
  would ask, and the commands Codex runs are read-only unless you pass `sandbox: "workspace-write"`.
- The sandbox of Codex needs Linux user namespaces, which a container usually lacks. There, pass
  `sandbox: "danger-full-access"` and let the container be the limit.
- The settings and MCP servers of the checkout are not loaded in Claude Code, nor is the `config.toml` of the
  user in Codex.
- A run is stopped, with every process it started, when `signal` aborts or after `timeoutMs` (30 minutes).
- A run that gives no answer rejects with a `CliAgentError`. Its `code` is `cli_agent_not_started`,
  `cli_agent_failed`, `cli_agent_timed_out` or `cli_agent_invalid_output`.
- `output` is parsed and not checked against `schema`. Check it before you act on it.

## Permissions

`onPermissionRequest` is required, and creating the tool without it throws a `ConfigurationError`. One that
throws refuses. What reaches it is what the other SDK asks about:

- Claude asks about a tool that `allowedTools`, `permissionMode` or a hook of yours did not settle. It does
  not ask about tools it considers safe, such as reading a file in `cwd`.
- OpenAI asks about tools declared with `needsApproval`. The others run without asking.

The hooks, permissions and budget of your LoopZero agent apply to the call of this tool, and not to what the
other agent does inside it.

## Conversations

Calls made in one conversation of your agent continue one session of the other agent, one call at a time.
Two conversations never share a session. Session ids (Claude) and messages (OpenAI) are kept in memory for
the last 1,000 conversations:

- Claude keeps the session itself on disk. Pass `resume: { get, set, delete }` to keep the ids in your
  database, or `resume: false` to start over on every call.
- For OpenAI, pass `session: (threadId) => yourSession` with any `Session` of that SDK, or `session: false`.

## Checks

The Claude half was run with the real Claude Code process against a local stand-in for the Messages API. The
OpenAI half is tested with the real SDK over a model that answers from a list. Neither has been tried with a
paid model. `runClaudeCode` was run with Claude Code 2.1.345 and a real model. `runCodex` is tested with a
stand-in for the command.
