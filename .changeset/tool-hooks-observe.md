---
"loopzero-sdk": patch
---

The tool lifecycle hooks get copies of the arguments and of the result. Changing them in a hook changed what the tool ran with and what the model read ([#113](https://github.com/getloopscale/loopzero-sdk/issues/113)). When an MCP server fails during a call, `onToolEnd` gets the typed error, where it used to get only text ([#116](https://github.com/getloopscale/loopzero-sdk/issues/116)).
