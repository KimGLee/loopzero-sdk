---
"loopzero-sdk": minor
---

Evaluate conversations of several messages. A dataset row takes `followUps`, the user messages sent after `input` to the same agent, and scorers read the whole exchange in `context.conversation`. `Scorers.judgedConversation({ criteria })` has a judge score it. Rows with one message run as before.
