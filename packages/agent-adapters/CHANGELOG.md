# loopzero-agent-adapters

## 0.1.0

### Minor Changes

- [`06dc034`](https://github.com/getloopscale/loopzero-sdk/commit/06dc0345b8f366d2baa44b64737eb593fa0e7a0e) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - An agent written with the Claude Agent SDK or the OpenAI Agents SDK as a tool, in the new package `loopzero-agent-adapters` ([#53](https://github.com/getloopscale/loopzero-sdk/issues/53)). `createClaudeAgentTool` and `createOpenAIAgentTool` continue one session per conversation, and ask `onPermissionRequest` before the other agent uses a tool it has to ask about.

- [`47c8dc0`](https://github.com/getloopscale/loopzero-sdk/commit/47c8dc0a604ad56726c5859b6a117da9672b7435) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `loopzero-agent-adapters/cli` runs the Claude Code and Codex command line tools installed on the machine, each with the login its user gave it. `runClaudeCode` and `runCodex` send a prompt, return the answer (parsed when a `schema` is given) and stop the tool with every process it started on a timeout or an abort.

### Patch Changes

- Updated dependencies [[`6f2cf9d`](https://github.com/getloopscale/loopzero-sdk/commit/6f2cf9d02979be8f18de47bd5f0c5a5958a443e6), [`ef1c187`](https://github.com/getloopscale/loopzero-sdk/commit/ef1c187953d3380233d2f30806510f019dc7ea68), [`ef1c187`](https://github.com/getloopscale/loopzero-sdk/commit/ef1c187953d3380233d2f30806510f019dc7ea68), [`d03f0b7`](https://github.com/getloopscale/loopzero-sdk/commit/d03f0b72e21d0f2cf938b45a80cb8a4ec7b74ea2), [`92c93b9`](https://github.com/getloopscale/loopzero-sdk/commit/92c93b92712166e3328ffb165eb94ec95d56cbef), [`b4d015d`](https://github.com/getloopscale/loopzero-sdk/commit/b4d015d22dc98f10bf3e926fbf2ff706dd2c4333), [`1b7fb5c`](https://github.com/getloopscale/loopzero-sdk/commit/1b7fb5c5d1e8366e25983427402fac38cd884d73), [`f2842c8`](https://github.com/getloopscale/loopzero-sdk/commit/f2842c88636959e5d25ab73704e35346410f2aef), [`f2842c8`](https://github.com/getloopscale/loopzero-sdk/commit/f2842c88636959e5d25ab73704e35346410f2aef), [`5170eda`](https://github.com/getloopscale/loopzero-sdk/commit/5170eda91f46c7da1b6d9e589a63ad38bbd315bb), [`896be4f`](https://github.com/getloopscale/loopzero-sdk/commit/896be4fe864afc6424b87f562487f3e7035b9a1c), [`896be4f`](https://github.com/getloopscale/loopzero-sdk/commit/896be4fe864afc6424b87f562487f3e7035b9a1c), [`6f2cf9d`](https://github.com/getloopscale/loopzero-sdk/commit/6f2cf9d02979be8f18de47bd5f0c5a5958a443e6), [`569bee0`](https://github.com/getloopscale/loopzero-sdk/commit/569bee026352e12898343dcbe9824200c26e83a2), [`578446c`](https://github.com/getloopscale/loopzero-sdk/commit/578446cfd603520d75c366f10992c57d3f0443fe)]:
  - loopzero-sdk@0.8.0
