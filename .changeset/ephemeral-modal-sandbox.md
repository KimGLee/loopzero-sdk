---
"loopzero-sandbox-modal": minor
---

`loopzero-sandbox-modal` runs one job in a sandbox that lives only for that job, and calls Functions already published on Modal.

- `withEphemeralModalSandbox(spec, run, { client, signal?, lock? })` creates a sandbox from an image declared in TypeScript (`{ from, commands }`, built with `fromRegistry` and `dockerfileCommands`), passes it to `run` and terminates it when `run` resolves, when it throws, and at once when `signal` aborts. `lifetimeMs` is required. `cpu`, `memoryMiB`, `gpu`, `idleTimeoutMs`, `workdir`, `env`, `secrets` and `volumes` go to Modal. The network is blocked unless the spec says `{ allowDomains }` or `"open"`, and the sandbox's `networkPolicy` says which. A `lock` keeps jobs with the same key from running at the same time.
- `callModalFunction({ client, app, fn, input, timeoutMs, parse, signal? })` spawns a published Function, cancels it on abort and past the deadline, and throws `ModalCallError` (`modal_call_failed`, `modal_call_timeout`, `modal_call_invalid_response`).
- Every sandbox from this package now supports `readFileBytes` and `executeStreaming`. Modal's own read limit is reported as `SandboxFileTooLargeError`, and an aborted streaming command is killed through its recorded pid.
- `ModalSandbox` now needs `filesystem.readBytes`. A `modal` Sandbox has it; a hand-written stand-in needs to add it. The package takes an authenticated client typed as `ModalClientLike` and never reads a token.
