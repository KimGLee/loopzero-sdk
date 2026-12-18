---
"loopzero-sdk": patch
---

`Task.cancel` on a queued task that another registry sharing the store owns now returns `{ cancelled: false, alreadyTerminal: false }` when the store rejects the `cancelled` write. It used to return `cancelled: true` while the task stayed queued, and the owner then ran it to completion ([#171](https://github.com/getloopscale/loopzero-sdk/issues/171)).
