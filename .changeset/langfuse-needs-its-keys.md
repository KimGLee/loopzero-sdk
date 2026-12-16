---
"loopzero-sdk": patch
---

Telemetry auto-detection no longer attaches the Langfuse span processor when `LANGFUSE_PUBLIC_KEY` or `LANGFUSE_SECRET_KEY` is missing or blank, and reports Langfuse as detected but not wired. Before, an app that only had `@langfuse/otel` installed sent its spans to Langfuse Cloud and got a 401 for each export ([#156](https://github.com/getloopscale/loopzero-sdk/issues/156)).
