---
"loopzero-sdk": patch
---

`LocalSandbox` resolves a relative `workDir` once, against the process's working directory, so `glob()` without a `cwd` searches the directory the files were written to. It used to resolve the path a second time from inside `workDir`, and either failed with `sandbox_derived_helper_failed` or searched a nested directory of the same name ([#151](https://github.com/getloopscale/loopzero-sdk/issues/151)).
