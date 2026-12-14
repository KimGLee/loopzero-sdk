---
"loopzero-sdk": minor
---

The `agent.send`, `llm.call` and `tool.call` spans carry the OpenTelemetry GenAI attributes beside the current ones: `gen_ai.operation.name`, `gen_ai.request.model`, `gen_ai.provider.name` and `gen_ai.usage.input_tokens` / `output_tokens` on the agent and LLM spans, and `gen_ai.tool.name` / `gen_ai.tool.call.id` on the tool span. `gen_ai.provider.name` is the provider the run resolved to, such as `openrouter` or `lmstudio`, where the existing `provider` attribute names the client (#33).
