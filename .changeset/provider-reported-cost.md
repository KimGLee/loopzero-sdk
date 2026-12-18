---
"loopzero-sdk": minor
---

A provider on the Anthropic Messages wire can now report a cost of its own: a `usage.cost` in USD on `message_start` or `message_delta` is read like OpenRouter's, and the run is priced from it when every request reported one. Such a figure is the provider's own calculation and not a bill, so `run.cost` reads `status: "estimated"` with the new `CostSource` value `"provider_reported"`. OpenRouter's billed cost stays `actual` / `openrouter_api`, and a run that mixes the two is labelled `estimated` / `provider_reported`. Without a reported cost nothing changes.
