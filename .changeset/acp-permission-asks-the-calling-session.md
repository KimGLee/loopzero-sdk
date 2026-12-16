---
"loopzero-acp": patch
---

When one agent serves several ACP sessions in `ask` or `deny` mode, a tool call now goes only through the permission veto of the session whose prompt made it. Each session's veto used to gate every tool call of the shared agent, so the client of an idle session was asked to approve another session's tools, and its refusal blocked them ([#139](https://github.com/getloopscale/loopzero-sdk/issues/139)).
