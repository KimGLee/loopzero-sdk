---
"loopzero-sdk": patch
---

WebSocket subscriptions now reconnect after an abnormal close (1006) and resume from the last tracked event. Automatic transport selection falls back to SSE when the WebSocket upgrade fails. Cancelling a subscription during the handshake or a retry stops it without sending another request.
