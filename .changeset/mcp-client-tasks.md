---
"loopzero-sdk": minor
---

A tool call that an MCP server of revision `2026-07-28` turns into a task resolves to the result of the task ([#42](https://github.com/getloopscale/loopzero-sdk/issues/42)). The client polls at the interval the server suggests, asks the user through `onMcpElicitation` when the task needs input, and sends `tasks/cancel` when the run is cancelled or the client closes. New `NetworkError` codes: `mcp_task_aborted`, `mcp_task_expired` and `mcp_task_input_unsupported`.
