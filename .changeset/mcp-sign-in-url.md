---
"loopzero-sdk": minor
---

`auth.oauth.onAuthorizationUrl` receives the URL where the user signs in to an MCP server, to open or show it. Without it the URL goes to the diagnostics sink, and with neither one the flow rejects at once with `oauth_url_not_shown`. It used to wait five minutes for a sign-in nobody was asked for ([#82](https://github.com/getloopscale/loopzero-sdk/issues/82)).
