---
"loopzero-sdk": minor
"loopzero-sdk-tools": minor
---

A sandbox backend can report its life: `sandboxId`, and optional `start`, `restart` and `reset` that resolve `{ outcome: "created" | "connected", sandboxId }`. `E2BSandbox.connect({ e2b, apiKey, sandboxId, reattach })` creates or reattaches an e2b sandbox through the `Sandbox` class you pass in; with `reattach: "required"` a missing sandbox throws `SandboxReattachError` instead of being replaced. `createRestartSandboxTool` in `loopzero-sdk-tools` restarts the sandbox and falls back to `reset` when the old one is gone (#36).
