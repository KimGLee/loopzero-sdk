---
"loopzero-sdk": patch
---

`Task.cancel` keeps its promise for queued and remote tasks. A task cancelled while it waited for a slot never starts, whether `Task.cancel` or `loopzero-sdk tasks cancel` from another process cancelled it, and its subscribers see one `cancelled` event. Before, the work ran once a slot freed and the task ended `finished`. For a running task that another process sharing the store owns, `Task.cancel` now writes `cancelRequested: true`, as the CLI does, so the owner stops at its next checkpoint; it used to report success and write nothing ([#136](https://github.com/getloopscale/loopzero-sdk/issues/136)).
