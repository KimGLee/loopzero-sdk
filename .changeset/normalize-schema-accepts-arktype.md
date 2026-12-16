---
"loopzero-sdk": patch
---

`normalizeSchema()` accepts an ArkType schema as it is, without calling `.toJsonSchema()` first. An ArkType schema is a function, and the check for a `.toJsonSchema()` method only looked at objects, so it threw `unsupported_schema` ([#141](https://github.com/getloopscale/loopzero-sdk/issues/141)).
