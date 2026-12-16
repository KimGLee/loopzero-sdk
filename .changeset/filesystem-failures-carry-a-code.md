---
"loopzero-skills-registry": patch
---

`buildSkillPackage` rejects a missing folder with `SkillsRegistryError` code `not_found`, and `installSkill` rejects a skills folder it cannot create with `install_failed`; both threw a native filesystem error before ([#130](https://github.com/getloopscale/loopzero-sdk/issues/130)).
