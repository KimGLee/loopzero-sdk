---
"loopzero-sdk": minor
---

`HostedSandbox` in `loopzero-sdk/sandbox` reads binary files and streams a command's output when the provider's driver can.

- `readFileBytes(path, { maxBytes? })` returns a file's bytes unchanged. A relative path is read from `workDir`. Above `maxBytes` (default 512 MiB) it throws `SandboxFileTooLargeError` (`sandbox_file_too_large`, with `path`, `maxBytes` and `sizeBytes`). A driver without `read` makes it throw `SandboxNotSupportedError` (`sandbox_not_supported`), and no `cat` runs in its place.
- `executeStreaming` exists when the driver has `runStreaming`. It hands over stdout lines while the command runs and answers like `execute`; an abort stops the command and answers with the output so far.
- `HostedSandboxDriver` gets two optional members, `read(instance, path)` and `runStreaming(instance, command, options)`, whose options type is the new `HostedStreamingOptions`. Drivers written before this change keep working.
