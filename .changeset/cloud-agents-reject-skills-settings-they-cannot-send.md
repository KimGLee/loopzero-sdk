---
"loopzero-sdk": patch
---

A cloud agent no longer drops static skills settings without a word. `Agent.create()` rejects `skills.autoInject: false`, `skills.inline`, `skills.skillsDir`, `skills.bundledDirs` and `skills.userDir` with `ConfigurationError` code `cloud_incompatible_skills_setting`, since the run request carries only `skills.enabled`. An empty `skills.enabled` is now sent as `[]`, which enables no skill; it used to produce the same request as no setting at all, which enables every skill ([#132](https://github.com/getloopscale/loopzero-sdk/issues/132)).
