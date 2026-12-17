---
"loopzero-sdk": patch
---

`outputProcessors` now run on the text of every model round before it reaches any surface of the run. `run.stream()`, `run.events()`, `SendOptions.onDelta`, `run.conversation()` and the stored history get the processed text, so a redacted answer no longer goes back to the model on the next turn. Before, only `run.wait()` got it. The text the model writes before a tool call goes through the processors too. A blocked text reaches none of these: the run ends `cancelled` with its `tripwire` and keeps `usage` and `cost`, and the tools called in that round do not run.

This changes what `onDelta` delivers when output processors are configured. The text of a round no longer streams token by token: it arrives as one `text-delta`, already processed, when the round ends. Reasoning deltas still stream live. Without output processors nothing changes. The `transform_llm_output` plugin hook runs first, and the processors see its output ([#160](https://github.com/getloopscale/loopzero-sdk/issues/160)).
