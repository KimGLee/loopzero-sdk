---
"loopzero-agent-adapters": minor
---

An agent written with the Claude Agent SDK or the OpenAI Agents SDK as a tool, in the new package `loopzero-agent-adapters` ([#53](https://github.com/getloopscale/loopzero-sdk/issues/53)). `createClaudeAgentTool` and `createOpenAIAgentTool` continue one session per conversation, and ask `onPermissionRequest` before the other agent uses a tool it has to ask about.
