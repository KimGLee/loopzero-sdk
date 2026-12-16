---
"loopzero-sdk": patch
---

The MCP sign-in listens on `auth.oauth.localhostPort` and names it in the redirect URL. The option was ignored and the port was always random ([#57](https://github.com/getloopscale/loopzero-sdk/issues/57)). A port that is taken ends the flow with `oauth_bind_failed`.
