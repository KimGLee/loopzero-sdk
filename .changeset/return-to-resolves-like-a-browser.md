---
"loopzero-sdk": patch
---

`validateReturnTo` checks where the returned path resolves, as a browser does, and falls back to `/` when that is not the app's own origin.
