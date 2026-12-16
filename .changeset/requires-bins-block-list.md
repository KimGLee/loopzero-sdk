---
"loopzero-sdk": patch
---

`requires-bins` and `dependencies` written as a YAML block list are read, and a value that is not a list of names makes the skill invalid with `schema_invalid` instead of loading it as if it required nothing ([#126](https://github.com/getloopscale/loopzero-sdk/issues/126)).
