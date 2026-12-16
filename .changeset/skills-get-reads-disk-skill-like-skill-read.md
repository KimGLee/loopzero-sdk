---
"loopzero-sdk": patch
---

`agent.skills.get()` returns a skill read from disk the way `skill_read` does, with `${CLAUDE_SKILL_DIR}` replaced by the skill's folder and the files of `references/` as `references` ([#125](https://github.com/getloopscale/loopzero-sdk/issues/125)).
