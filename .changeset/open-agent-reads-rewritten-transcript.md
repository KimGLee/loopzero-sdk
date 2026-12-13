---
"loopzero-sdk": patch
---

An agent that stays open after `Agent.compact` or `Agent.injectSessionTurn` sends the rewritten history on its next turn: the preserved user messages, the compact summary and later turns, or the injected pair after the earlier ones ([#18](https://github.com/getloopscale/loopzero-sdk/issues/18)). Both calls dropped the in-memory session, but only agent init read the transcript back from disk, so that request carried just the system prompt and the new user message. Each send now reloads the transcript when the session was dropped, which matches what a disposed and reopened agent sees.
