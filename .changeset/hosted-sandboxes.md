---
"loopzero-sdk": minor
---

A base for sandboxes that run on a provider's machines ([#52](https://github.com/getloopscale/loopzero-sdk/issues/52)). `HostedSandbox.connect(driver, options)`, in `loopzero-sdk/sandbox`, creates a sandbox or comes back to one by id, over a driver of a few calls. `loopzero-sdk/testing` exports `hostedSandboxConformanceCases`, the cases every driver has to pass, and `createFakeSandboxHost`, which runs them on local directories.
