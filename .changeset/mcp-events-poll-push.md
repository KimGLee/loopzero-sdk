---
"loopzero-sdk": minor
---

`createMcpEventSubscriber(...).watch()` follows an MCP event by push or poll and continues from a stored position after a restart ([#44](https://github.com/getloopscale/loopzero-sdk/issues/44)). `createFileMcpEventCursors` keeps the positions in a file. `server` also takes a stdio server. Requests of the Events extension now carry the `Mcp-Name` and `Mcp-Param-*` headers that revision `2026-07-28` asks for, webhook subscriptions included.
