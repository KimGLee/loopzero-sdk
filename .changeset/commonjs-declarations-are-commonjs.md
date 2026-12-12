---
"loopzero-acp": patch
"loopzero-cli": patch
"loopzero-memory-honcho": patch
"loopzero-memory-loopmem": patch
"loopzero-memory-mem0": patch
"loopzero-memory-supermemory": patch
"loopzero-sdk-budget": patch
"loopzero-sdk-cache": patch
"loopzero-sdk-handoff": patch
"loopzero-sdk-memory": patch
"loopzero-sdk-pty": patch
"loopzero-sdk-tools": patch
"loopzero-sdk": patch
"loopzero-skills-registry": patch
"loopzero-storage-postgres": patch
---

A CommonJS project that checks library types (`skipLibCheck: false`) now compiles against these packages under `module: node16` ([#20](https://github.com/getloopscale/loopzero-sdk/issues/20)). The `.d.cts` entries imported the per-module `.d.ts` files, which TypeScript reads as ES modules because the packages are `"type": "module"`, so `import { Agent } from "loopzero-sdk"` in such a project failed with 95 TS1479 errors on 0.5.0 (0.4.5 already had 9 on `loopzero-sdk/workflow`). Every module a CommonJS entry reaches now has its own `.d.cts`. In `loopzero-acp/client`, the types of `@agentclientprotocol/sdk`, which publishes ES module types only, are imported with `resolution-mode: "import"`, which needs TypeScript 5.3 or later. ES module projects and exported types are unchanged.
