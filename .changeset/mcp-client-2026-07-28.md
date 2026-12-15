---
"loopzero-sdk": minor
---

The MCP client connects to servers that speak revision `2026-07-28`, over stdio and over Streamable HTTP, with tools, resources, prompts, elicitation, notifications and log levels ([#41](https://github.com/getloopscale/loopzero-sdk/issues/41)). It asks each server which revision it speaks and goes on with `initialize` for one of 2025. `protocolVersion` accepts `"2026-07-28"`, and pinning an older revision skips the question. The protocol is now handled by `@modelcontextprotocol/client` 2.x.

What changes for a server of 2025:

- It gets a `server/discover` request first, unless the revision is pinned. One that exits on it is started again without it.
- It gets `notifications/initialized` after the handshake, which the client used to leave out.
- An error it answers to `initialize` or `tools/list` rejects with `NetworkError` code `mcp_rpc_error`. It used to be read as a server with no tools.
- An HTTP reply must carry the `id` of its request and a JSON or event stream content type.
