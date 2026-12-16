---
"loopzero-sdk": patch
---

A `classify` function that throws on one row no longer rejects `Eval.run()`. The run resolves with every row, and the row it threw on carries the message in the new optional `EvalRowResult.classifyError` field, with no `outcome`, as a throwing scorer is recorded on its row ([#144](https://github.com/getloopscale/loopzero-sdk/issues/144)).
