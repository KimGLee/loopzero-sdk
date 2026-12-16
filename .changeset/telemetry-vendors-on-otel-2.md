---
"loopzero-sdk": patch
---

Telemetry auto-detection now finds Langfuse and Arize Phoenix under the names they are published as, `@langfuse/otel` and `@arizeai/phoenix-otel`, and wires them, along with PostHog, on an OpenTelemetry 2.x provider. A 2.x `BasicTracerProvider` takes its span processors only in its constructor, so the SDK hands the spans it starts to the vendor processor itself, and the provider's `forceFlush()` and `shutdown()` reach that processor too. On a 1.x provider the processor is still added with `addSpanProcessor` ([#146](https://github.com/getloopscale/loopzero-sdk/issues/146)).
