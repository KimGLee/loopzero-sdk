---
"loopzero-sdk-handoff": patch
---

`maxHandoffDepth` and the pair check stop a loop of handoffs. The count started again at every transfer, so two agents could send the work to each other without end. A transfer made by the receiver of another one now continues its chain, through `handoffTo` too, and the smallest limit in the chain applies ([#58](https://github.com/getloopscale/loopzero-sdk/issues/58)).
