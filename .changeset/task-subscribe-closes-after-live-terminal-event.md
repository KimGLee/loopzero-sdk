---
"loopzero-sdk": patch
---

`Task.subscribe` closes after `finished`, `errored` or `cancelled` when the event reaches a consumer already waiting on it. The `for await` loop used to receive the event and then wait forever ([#137](https://github.com/getloopscale/loopzero-sdk/issues/137)).
