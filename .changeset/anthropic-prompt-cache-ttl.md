---
"loopzero-sdk": minor
---

`SendOptions.promptCache` (also through `Agent.create({ sendDefaults })`) marks the last tool and the latest message for Anthropic prompt caching, with `ttl: "5m"` or `"1h"` on every mark and `scope: "conversation"` or `"system"`. A request never carries more than the API's 4 marks: the earliest system marks are dropped first. Only the Anthropic, Bedrock and Vertex Anthropic wires read it; without the option every request is unchanged (#32).
