---
"loopzero-sdk": patch
---

WebSocket subscriptions now reconnect after an abnormal close (1006). Both WebSocket and SSE reconnects send the last tracked ID to the server so a handler can resume through `ctx.lastEventId`. Automatic transport selection falls back to SSE when the WebSocket upgrade fails. Cancelling a subscription during the handshake or a retry stops it without sending another request.
