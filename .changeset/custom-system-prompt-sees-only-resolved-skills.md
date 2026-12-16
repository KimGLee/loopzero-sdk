---
"loopzero-sdk": patch
---

A custom `systemPrompt` function receives in `ctx.skills` only the skills a `skills` resolver enables for that send. With a resolver it received every discovered skill, so a prompt that formats its own skill list could show the model names and descriptions the resolver had excluded ([#133](https://github.com/getloopscale/loopzero-sdk/issues/133)).
