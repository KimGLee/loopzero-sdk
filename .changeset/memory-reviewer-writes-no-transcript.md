---
"loopzero-sdk": patch
---

The post-turn memory reviewer no longer writes a transcript of its own run under `<cwd>/.loopzero/memory/sessions/`, where it left a copy of the reviewed turn outside the user's memory partition (getloopscale/loopzero#90). Facts it saves still go to the parent agent's memory.
