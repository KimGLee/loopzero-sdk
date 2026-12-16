---
"loopzero-sdk": patch
---

An HTTP MCP server configured with both `auth.oauth` and an `Authorization` header in `headers` now gets one `Authorization` value on the notification stream request: the configured one, as on every other request. The `GET` that opens the stream used to send the OAuth bearer and the configured value joined into one header ([#154](https://github.com/getloopscale/loopzero-sdk/issues/154)).
