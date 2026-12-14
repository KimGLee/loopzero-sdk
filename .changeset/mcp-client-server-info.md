---
"loopzero-sdk": minor
---

Add `clientInfo` to MCP server configs, so a product can name itself in `initialize` instead of `loopzero-sdk`, and `McpConnection.serverInfo`, the name and version the server answered. Both use the new public type `McpImplementationInfo` (#28).
