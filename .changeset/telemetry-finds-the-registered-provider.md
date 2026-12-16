---
"loopzero-sdk": patch
---

Langfuse, PostHog and Arize Phoenix attach to the tracer provider the app registered. They looked for `addSpanProcessor` on the proxy that `@opentelemetry/api` returns and never found it ([#107](https://github.com/getloopscale/loopzero-sdk/issues/107)).
