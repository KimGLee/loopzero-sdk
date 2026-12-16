---
"loopzero-sdk": patch
---

A cloud agent now sends an MCP server configured with a `url` and no `type` as an `http` server, the documented default. It used to drop it from `cloudPayload` and the run request without a word. A server with `type: "sse"`, which the cloud run request cannot carry, is refused by `Agent.create()` with `ConfigurationError` code `cloud_incompatible_mcp_transport`, before the agent is created on the service ([#143](https://github.com/getloopscale/loopzero-sdk/issues/143)).
