---
"loopzero-sdk": patch
---

`Cron.create` refuses a job for a cloud agent with `ConfigurationError` code `cron_cloud_unsupported`. Such a job was accepted and never fired. The documentation of `Cron.create`, `CronJob` and `CronRuntime` says that jobs live in the memory of the process and end with it ([#62](https://github.com/getloopscale/loopzero-sdk/issues/62)).
