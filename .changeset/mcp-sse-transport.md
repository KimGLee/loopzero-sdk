---
"loopzero-sdk": patch
---

An MCP server with `type: "sse"` is reached over the HTTP+SSE transport: the client opens the event stream and posts to the endpoint it names. The type was ignored, and these servers refused the connection ([#108](https://github.com/getloopscale/loopzero-sdk/issues/108)).
