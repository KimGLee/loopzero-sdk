---
"loopzero-sdk": minor
---

An MCP tool that answers with an image now hands the model that image ([#24](https://github.com/getloopscale/loopzero-sdk/issues/24)). The agent loop kept only the `text` parts of a `tools/call` result, so a screenshot reached the model as an empty string, and so did an embedded resource, a resource link and an audio part. Images now pass as image blocks, in the order the server sent them; an embedded text resource passes its text; a resource link, an audio part and a binary resource become a line of text naming what came back. A result made only of text is the same string as before.

`McpToolCallResult.content` now declares every part the protocol defines (`McpTextContent`, `McpImageContent`, `McpAudioContent`, `McpResourceLinkContent`, `McpEmbeddedResourceContent`, exported from `loopzero-sdk/mcp`) in place of text only. Code that reads `.text` from a part must first check `part.type === "text"`.
