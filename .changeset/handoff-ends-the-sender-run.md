---
"loopzero-sdk-handoff": minor
---

A handoff ends the sender's run with the receiver's answer. The sender used to get it as a tool result, call its model again and could replace it. When the receiver fails, the sender's model sees a failed tool call and carries on ([#105](https://github.com/getloopscale/loopzero-sdk/issues/105)).
