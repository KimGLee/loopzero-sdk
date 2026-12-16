# loopzero-skills-registry

## 0.2.1

### Patch Changes

- [`3363d07`](https://github.com/getloopscale/loopzero-sdk/commit/3363d072ee725afc31c9ccbfd44c94e5aea9d1f4) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The registry handler's default `onError` writes one stderr line per failure, the error name and message without the stack trace, as its documentation says ([#131](https://github.com/getloopscale/loopzero-sdk/issues/131)).

- [`3363d07`](https://github.com/getloopscale/loopzero-sdk/commit/3363d072ee725afc31c9ccbfd44c94e5aea9d1f4) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `buildSkillPackage` rejects a missing folder with `SkillsRegistryError` code `not_found`, and `installSkill` rejects a skills folder it cannot create with `install_failed`; both threw a native filesystem error before ([#130](https://github.com/getloopscale/loopzero-sdk/issues/130)).

- [`3363d07`](https://github.com/getloopscale/loopzero-sdk/commit/3363d072ee725afc31c9ccbfd44c94e5aea9d1f4) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `publishSkill` reports a registry's 413 answer as `too_large`, with the registry's message, instead of `unreachable` ([#129](https://github.com/getloopscale/loopzero-sdk/issues/129)).

## 0.2.0

### Minor Changes

- [`e46f69e`](https://github.com/getloopscale/loopzero-sdk/commit/e46f69e7a3fa5504529c1a68e074393946fe4128) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The oldest supported Node is 22.19. It was 22.12.

## 0.1.2

### Patch Changes

- [`a06d5af`](https://github.com/getloopscale/loopzero-sdk/commit/a06d5af29777c5a10cf7bd59e2c0ab02470d1a9f) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - A CommonJS project that checks library types (`skipLibCheck: false`) now compiles against these packages under `module: node16` ([#20](https://github.com/getloopscale/loopzero-sdk/issues/20)). The `.d.cts` entries imported the per-module `.d.ts` files, which TypeScript reads as ES modules because the packages are `"type": "module"`, so `import { Agent } from "loopzero-sdk"` in such a project failed with 95 TS1479 errors on 0.5.0 (0.4.5 already had 9 on `loopzero-sdk/workflow`). Every module a CommonJS entry reaches now has its own `.d.cts`. In `loopzero-acp/client`, the types of `@agentclientprotocol/sdk`, which publishes ES module types only, are imported with `resolution-mode: "import"`, which needs TypeScript 5.3 or later. ES module projects and exported types are unchanged.

## 0.1.1

### Patch Changes

- [`9be182c`](https://github.com/getloopscale/loopzero-sdk/commit/9be182ce029a3d66401918a5bc60e34d51c20c90) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The type declarations are now one `.d.ts` file per source module, written by TypeScript 7, in place of one bundled file per entry point. The exported names and their types are the same: a comparison of every entry point under `moduleResolution: node16`, before and after, found no export added or removed and no type changed. What a reader can notice is the layout under `dist/` (in `loopzero-sdk-tools` the per-module files sit under `dist/types/`) and the editor tooltip of 19 exports. The bundler had attached the comment at the top of their source file to the first declaration below it, so `EvictReason` described itself as the live agent cache and `AsyncSemaphore` carried an `@internal` tag. Each of the 19 now has its own description.

## 0.2.0

### Minor Changes

- [#1577](https://github.com/getloopscale/loopzero-sdk/pull/1577) [`f0a7881`](https://github.com/getloopscale/loopzero-sdk/commit/f0a7881cc68f3daf52ff6f30a4ae787b9769dfdb) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - Add a `loopzero-skills-registry` command that serves the registry handler over `node:http` (`--dir`, `--port`, `--host`; token from `SKILLS_REGISTRY_TOKEN`).

## 0.1.0

### Minor Changes

- [#1337](https://github.com/getloopscale/loopzero-sdk/pull/1337) [`66fb5f1`](https://github.com/getloopscale/loopzero-sdk/commit/66fb5f1f5c9a50f6a18714e311d522cb0a7ced73) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - Add `searchSkills`, `buildSkillPackage` and `publishSkill` with the same HTTPS-or-loopback guard, timeout and byte cap as install, and the error codes `unauthorized`, `version_exists` and `rejected` ([#1055](https://github.com/getloopscale/loopzero-sdk/issues/1055)).

- [#1340](https://github.com/getloopscale/loopzero-sdk/pull/1340) [`3ae5204`](https://github.com/getloopscale/loopzero-sdk/commit/3ae520416f93db09a9b19a87d4c06497df5ab7c9) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - Add `createSkillsRegistryHandler`, a fetch-style reference registry server that stores immutable versions on disk with the digest saved at publish time ([#1056](https://github.com/getloopscale/loopzero-sdk/issues/1056)).

- [#1326](https://github.com/getloopscale/loopzero-sdk/pull/1326) [`c20f607`](https://github.com/getloopscale/loopzero-sdk/commit/c20f607c1c63c4a6c971d41d32c0707bae57f440) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - New package: skill package format, one SemVer parser, typed `SkillsRegistryError` codes, `downloadSkill` with digest, size and path checks, and an atomic `installSkill` with rollback ([#1054](https://github.com/getloopscale/loopzero-sdk/issues/1054)).
