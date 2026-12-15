---
"loopzero-sdk": patch
---

An MCP tool that answers with an image no longer ends the run on a provider that takes tool results as text only: the OpenAI-compatible chat completions, Responses and native Ollama wires ([#38](https://github.com/getloopscale/loopzero-sdk/issues/38)). Since 0.6.0 such a result failed with "does not support image content in tool results", and the text that came with the image was lost. These wires now send the text and a line naming the image that was left out. An image returned by a custom tool is still refused there, and Anthropic models still receive MCP images.
