---
"loopzero-sdk": patch
---

Subagents that inherit their parent's model now use the model selected for the current run, including parameters supplied to `send`. A subagent with its own model still uses that model.
