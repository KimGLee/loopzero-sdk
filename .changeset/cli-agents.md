---
"loopzero-agent-adapters": minor
---

`loopzero-agent-adapters/cli` runs the Claude Code and Codex command line tools installed on the machine, each with the login its user gave it. `runClaudeCode` and `runCodex` send a prompt, return the answer (parsed when a `schema` is given) and stop the tool with every process it started on a timeout or an abort.
