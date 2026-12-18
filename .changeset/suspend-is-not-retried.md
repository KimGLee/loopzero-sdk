---
"loopzero-sdk": patch
---

`ctx.suspend()` inside an `fn` step with a `retry` policy now suspends the workflow on the attempt that called it. The retry loop used to treat the suspension as a failure and run the handler again up to `maxAttempts`, which repeated its side effects, and the suspended step reported `attempts: 1` whatever the real count was. The suspended step result now counts every execution, including failed attempts before the suspension ([#170](https://github.com/getloopscale/loopzero-sdk/issues/170)).
