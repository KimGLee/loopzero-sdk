---
"loopzero-sdk": patch
---

Refreshing a stored OAuth credential is now safe across processes. `ensureFreshCredential` holds a file lock next to `auth.json` while it refreshes and re-reads the store under the lock, so a second app or worker that waited uses the token the first one rotated instead of sending the spent refresh token and failing with HTTP 400. Apps no longer need a separate `LOOPZERO_AUTH_HOME` each to avoid signing one another out. `proper-lockfile` moves from an optional peer to a regular dependency, so the lock works in every install ([#166](https://github.com/getloopscale/loopzero-sdk/issues/166)).
