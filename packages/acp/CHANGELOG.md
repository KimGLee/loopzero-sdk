# Changelog

## 0.1.14

### Patch Changes

- Updated dependencies [[`e878b6d`](https://github.com/getloopscale/loopzero-sdk/commit/e878b6d50270bab14b55da77f31a34a0a34b7835), [`41d6299`](https://github.com/getloopscale/loopzero-sdk/commit/41d62998d3191a4967d9603b448b39a4f06f0ed4), [`e878b6d`](https://github.com/getloopscale/loopzero-sdk/commit/e878b6d50270bab14b55da77f31a34a0a34b7835)]:
  - loopzero-sdk@0.14.0

## 0.1.13

### Patch Changes

- Updated dependencies [[`f16c32e`](https://github.com/getloopscale/loopzero-sdk/commit/f16c32e1accd2ee6796e842123ea481049521cb6), [`ce5350e`](https://github.com/getloopscale/loopzero-sdk/commit/ce5350eea4fc84ec3c707911f03cedf497e2e250), [`788faf3`](https://github.com/getloopscale/loopzero-sdk/commit/788faf343802dda91a6d400dd4701dcdd6daf431), [`50dd147`](https://github.com/getloopscale/loopzero-sdk/commit/50dd147648654d4b6efaae3aebdec09b0a192f0f), [`3d2da79`](https://github.com/getloopscale/loopzero-sdk/commit/3d2da799e69c241d9e2f912c049cb816952e31d7), [`b71ef44`](https://github.com/getloopscale/loopzero-sdk/commit/b71ef447cc8b804d421a96a0f959a46b95bbabe9), [`f16c32e`](https://github.com/getloopscale/loopzero-sdk/commit/f16c32e1accd2ee6796e842123ea481049521cb6), [`bedb99e`](https://github.com/getloopscale/loopzero-sdk/commit/bedb99e0357c41272d7f56d3bf50a30b69b1e2b0), [`8adee15`](https://github.com/getloopscale/loopzero-sdk/commit/8adee15cf2df9c87a75cd396eaa219ecc835e188)]:
  - loopzero-sdk@0.13.0

## 0.1.12

### Patch Changes

- Updated dependencies [[`0182eef`](https://github.com/getloopscale/loopzero-sdk/commit/0182eef2d8a8496fb15fdb2a50fcd3e357d398b4), [`f70610d`](https://github.com/getloopscale/loopzero-sdk/commit/f70610d1f20bf3c724b28a793b16f4308eebffdb)]:
  - loopzero-sdk@0.12.0

## 0.1.11

### Patch Changes

- Updated dependencies [[`98bab4d`](https://github.com/getloopscale/loopzero-sdk/commit/98bab4dac7c5dd61daabcd0061861614953feaa0)]:
  - loopzero-sdk@0.11.0

## 0.1.10

### Patch Changes

- [`6f90fc6`](https://github.com/getloopscale/loopzero-sdk/commit/6f90fc68abc3fd07ad3d3587080681472b380d27) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - When one agent serves several ACP sessions in `ask` or `deny` mode, a tool call now goes only through the permission veto of the session whose prompt made it. Each session's veto used to gate every tool call of the shared agent, so the client of an idle session was asked to approve another session's tools, and its refusal blocked them ([#139](https://github.com/getloopscale/loopzero-sdk/issues/139)).
- Updated dependencies [[`f44d76d`](https://github.com/getloopscale/loopzero-sdk/commit/f44d76dc1d62750614bfc4264aca4f3e264b63c1), [`9a107fc`](https://github.com/getloopscale/loopzero-sdk/commit/9a107fcf0b2211b43697916d1f4bea65893fc279), [`a76ed0d`](https://github.com/getloopscale/loopzero-sdk/commit/a76ed0d76d3b28b057a22633640c484bfc15ec8b), [`4fc45fb`](https://github.com/getloopscale/loopzero-sdk/commit/4fc45fba411d922622a8f8a53b0dd6fb62730e8c), [`3e300e5`](https://github.com/getloopscale/loopzero-sdk/commit/3e300e5fee1514fe2616f4ea52c2039ee893d483), [`8fc8938`](https://github.com/getloopscale/loopzero-sdk/commit/8fc8938a1c31cf362d205906e0283f0a2591fd98), [`ff9ee26`](https://github.com/getloopscale/loopzero-sdk/commit/ff9ee2649e80ed16698c2de9737305c3174cdd84), [`e4814c7`](https://github.com/getloopscale/loopzero-sdk/commit/e4814c77c01e1ae0ed9e5876e05efed310643805), [`de9a32b`](https://github.com/getloopscale/loopzero-sdk/commit/de9a32b8e55e11bb25799c7465d4faaaed4368d3), [`9272dff`](https://github.com/getloopscale/loopzero-sdk/commit/9272dff62507cba38937224d1430d6d0a26883eb), [`71a6ad1`](https://github.com/getloopscale/loopzero-sdk/commit/71a6ad12951c8ead5499893789116e5c0d624abf), [`3595c01`](https://github.com/getloopscale/loopzero-sdk/commit/3595c013bf98568fcdbed1e506522bc15dfc3cb8), [`98e8028`](https://github.com/getloopscale/loopzero-sdk/commit/98e8028e04cfa67e5ea1dfe355869e7624f460ad), [`22deb8c`](https://github.com/getloopscale/loopzero-sdk/commit/22deb8c796df1c7a10f8b511d97acb52ae3b0e54), [`88738dc`](https://github.com/getloopscale/loopzero-sdk/commit/88738dc6fc800942cb1e9cee6bedfc100531b066), [`612cb0a`](https://github.com/getloopscale/loopzero-sdk/commit/612cb0a2594ee7533e77836ba110722ce03670b2)]:
  - loopzero-sdk@0.10.0

## 0.1.9

### Patch Changes

- Updated dependencies [[`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`3e10aac`](https://github.com/getloopscale/loopzero-sdk/commit/3e10aac641b8a276b5fd14e733a6a08649ee7367), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`a28b964`](https://github.com/getloopscale/loopzero-sdk/commit/a28b964b0580127dc1ec6190c531658b9aa6a7ef), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`bd0a356`](https://github.com/getloopscale/loopzero-sdk/commit/bd0a3565cd95e460f6feb42a68257feef9a7924a), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`75e8bc3`](https://github.com/getloopscale/loopzero-sdk/commit/75e8bc3a9f8b1bc6157ba03d6a21f062c31a079a), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`2e57fa6`](https://github.com/getloopscale/loopzero-sdk/commit/2e57fa6453a0fb4b171d7672b78da1dbd765a21d), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`c08bb7b`](https://github.com/getloopscale/loopzero-sdk/commit/c08bb7b6f9e7241408878a323a1428f5d170ac90), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`a28b964`](https://github.com/getloopscale/loopzero-sdk/commit/a28b964b0580127dc1ec6190c531658b9aa6a7ef)]:
  - loopzero-sdk@0.9.0

## 0.1.8

### Patch Changes

- Updated dependencies [[`6f2cf9d`](https://github.com/getloopscale/loopzero-sdk/commit/6f2cf9d02979be8f18de47bd5f0c5a5958a443e6), [`ef1c187`](https://github.com/getloopscale/loopzero-sdk/commit/ef1c187953d3380233d2f30806510f019dc7ea68), [`ef1c187`](https://github.com/getloopscale/loopzero-sdk/commit/ef1c187953d3380233d2f30806510f019dc7ea68), [`d03f0b7`](https://github.com/getloopscale/loopzero-sdk/commit/d03f0b72e21d0f2cf938b45a80cb8a4ec7b74ea2), [`92c93b9`](https://github.com/getloopscale/loopzero-sdk/commit/92c93b92712166e3328ffb165eb94ec95d56cbef), [`b4d015d`](https://github.com/getloopscale/loopzero-sdk/commit/b4d015d22dc98f10bf3e926fbf2ff706dd2c4333), [`1b7fb5c`](https://github.com/getloopscale/loopzero-sdk/commit/1b7fb5c5d1e8366e25983427402fac38cd884d73), [`f2842c8`](https://github.com/getloopscale/loopzero-sdk/commit/f2842c88636959e5d25ab73704e35346410f2aef), [`f2842c8`](https://github.com/getloopscale/loopzero-sdk/commit/f2842c88636959e5d25ab73704e35346410f2aef), [`5170eda`](https://github.com/getloopscale/loopzero-sdk/commit/5170eda91f46c7da1b6d9e589a63ad38bbd315bb), [`896be4f`](https://github.com/getloopscale/loopzero-sdk/commit/896be4fe864afc6424b87f562487f3e7035b9a1c), [`896be4f`](https://github.com/getloopscale/loopzero-sdk/commit/896be4fe864afc6424b87f562487f3e7035b9a1c), [`6f2cf9d`](https://github.com/getloopscale/loopzero-sdk/commit/6f2cf9d02979be8f18de47bd5f0c5a5958a443e6), [`569bee0`](https://github.com/getloopscale/loopzero-sdk/commit/569bee026352e12898343dcbe9824200c26e83a2), [`578446c`](https://github.com/getloopscale/loopzero-sdk/commit/578446cfd603520d75c366f10992c57d3f0443fe)]:
  - loopzero-sdk@0.8.0

## 0.1.7

### Patch Changes

- Updated dependencies [[`b497c19`](https://github.com/getloopscale/loopzero-sdk/commit/b497c1971b41840d56e75b63e758da51921135cf), [`f7b3a8e`](https://github.com/getloopscale/loopzero-sdk/commit/f7b3a8e2982c3be3c9da30fbc442bb6c80f5153c), [`3537a3e`](https://github.com/getloopscale/loopzero-sdk/commit/3537a3ed76dabbb4580ce58902f3dcf1bf4d9812)]:
  - loopzero-sdk@0.7.0

## 0.1.6

### Patch Changes

- Updated dependencies [[`1c5e80c`](https://github.com/getloopscale/loopzero-sdk/commit/1c5e80cdcf2b827881afe46960d07dffd4fff31a), [`5daa029`](https://github.com/getloopscale/loopzero-sdk/commit/5daa02922a39afd2e6e8b0b24b113ea1b5f33b10), [`c01c519`](https://github.com/getloopscale/loopzero-sdk/commit/c01c519d993dbafd8ba95e570bb6eebd1285b6a4), [`4c7cdeb`](https://github.com/getloopscale/loopzero-sdk/commit/4c7cdeb50c2c007ba44db433724706c3bd45f5fe), [`16ceac2`](https://github.com/getloopscale/loopzero-sdk/commit/16ceac26e4aefd7b20f51cf5b4ff68135c6cb906), [`e196536`](https://github.com/getloopscale/loopzero-sdk/commit/e196536347487dab468820f6e0172b3d1c66063a), [`fcd5787`](https://github.com/getloopscale/loopzero-sdk/commit/fcd57874ea21fa7126cd36504f41dd375880988f)]:
  - loopzero-sdk@0.6.0

## 0.1.5

### Patch Changes

- [`a06d5af`](https://github.com/getloopscale/loopzero-sdk/commit/a06d5af29777c5a10cf7bd59e2c0ab02470d1a9f) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - A CommonJS project that checks library types (`skipLibCheck: false`) now compiles against these packages under `module: node16` ([#20](https://github.com/getloopscale/loopzero-sdk/issues/20)). The `.d.cts` entries imported the per-module `.d.ts` files, which TypeScript reads as ES modules because the packages are `"type": "module"`, so `import { Agent } from "loopzero-sdk"` in such a project failed with 95 TS1479 errors on 0.5.0 (0.4.5 already had 9 on `loopzero-sdk/workflow`). Every module a CommonJS entry reaches now has its own `.d.cts`. In `loopzero-acp/client`, the types of `@agentclientprotocol/sdk`, which publishes ES module types only, are imported with `resolution-mode: "import"`, which needs TypeScript 5.3 or later. ES module projects and exported types are unchanged.

## 0.1.4

### Patch Changes

- [`9be182c`](https://github.com/getloopscale/loopzero-sdk/commit/9be182ce029a3d66401918a5bc60e34d51c20c90) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The type declarations are now one `.d.ts` file per source module, written by TypeScript 7, in place of one bundled file per entry point. The exported names and their types are the same: a comparison of every entry point under `moduleResolution: node16`, before and after, found no export added or removed and no type changed. What a reader can notice is the layout under `dist/` (in `loopzero-sdk-tools` the per-module files sit under `dist/types/`) and the editor tooltip of 19 exports. The bundler had attached the comment at the top of their source file to the first declaration below it, so `EvictReason` described itself as the live agent cache and `AsyncSemaphore` carried an `@internal` tag. Each of the 19 now has its own description.
- Updated dependencies [[`cb55836`](https://github.com/getloopscale/loopzero-sdk/commit/cb55836ef006b1c9bbb0c776f71a69ca0d4f9d84), [`9be182c`](https://github.com/getloopscale/loopzero-sdk/commit/9be182ce029a3d66401918a5bc60e34d51c20c90)]:
  - loopzero-sdk@0.5.0

## 0.1.3

### Patch Changes

- Updated dependencies [[`c8508a9`](https://github.com/getloopscale/loopzero-sdk/commit/c8508a9ac97c23870d716e5f5c67ad8ba3d4c375), [`6be7080`](https://github.com/getloopscale/loopzero-sdk/commit/6be7080200d17c95c041a57fad49a83bb14a9665), [`2aecb75`](https://github.com/getloopscale/loopzero-sdk/commit/2aecb7598943e9c975ff66a9eac3b42a3dd3a9e8), [`0e5af12`](https://github.com/getloopscale/loopzero-sdk/commit/0e5af12a1576359e0a00443f11fef4f370c656da), [`f359e2d`](https://github.com/getloopscale/loopzero-sdk/commit/f359e2d752d9bc0ef369dac27459ab552ec97c50), [`4677c68`](https://github.com/getloopscale/loopzero-sdk/commit/4677c68cbe3e3986e837f209cd0b983a98e6e3ad), [`0fd2897`](https://github.com/getloopscale/loopzero-sdk/commit/0fd28979cc1434566b168dac6fa2ed8345d6331c), [`f8d60b4`](https://github.com/getloopscale/loopzero-sdk/commit/f8d60b46d6f2c632f7aea07663cd27bbc7de9eb3), [`4ad5c18`](https://github.com/getloopscale/loopzero-sdk/commit/4ad5c18c0615b7bfbf60e9f31254e721f65474a4), [`5bd6943`](https://github.com/getloopscale/loopzero-sdk/commit/5bd694389d9bbb444da4dcb06e3163a8a0caa614), [`0e5af12`](https://github.com/getloopscale/loopzero-sdk/commit/0e5af12a1576359e0a00443f11fef4f370c656da), [`d7122c6`](https://github.com/getloopscale/loopzero-sdk/commit/d7122c6c1030d04ee71924550fa8a42f9b92c975)]:
  - loopzero-sdk@0.4.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`9c5b093`](https://github.com/getloopscale/loopzero-sdk/commit/9c5b0931d0d741c7026ebdae2a604dbbf944b660)]:
  - loopzero-sdk@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [`286343f`, [`603e425`](https://github.com/getloopscale/loopzero-sdk/commit/603e425086564ec3fe3927891c43a9ed76211b47), `286343f`, [`09726aa`](https://github.com/getloopscale/loopzero-sdk/commit/09726aa6fc3733c074a728e4edb54cde85b62ee9), `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, `286343f`, [`a4cbd73`](https://github.com/getloopscale/loopzero-sdk/commit/a4cbd73c6aab8f40735be6ab216491f42c9c7de7), `286343f`, [`3407fd6`](https://github.com/getloopscale/loopzero-sdk/commit/3407fd638347e1d05cb59a7e023c4b4b55a6358a), `286343f`, `286343f`, `286343f`]:
  - loopzero-sdk@0.2.0

## 4.2.7

### Patch Changes

- Updated dependencies [[`0f41d60`](https://github.com/getloopscale/loopzero-sdk/commit/0f41d60bced7fea5b5fc96b0e2c0883b93d80e68)]:
  - loopzero-sdk@15.0.0

## 4.2.6

### Patch Changes

- Updated dependencies [[`e993920`](https://github.com/getloopscale/loopzero-sdk/commit/e99392070843823814984b1db7be671a9fbdd030)]:
  - loopzero-sdk@14.0.0

## 4.2.5

### Patch Changes

- Updated dependencies [[`9b094dd`](https://github.com/getloopscale/loopzero-sdk/commit/9b094dd0065d3e147d82bf19c51a7ee887adf233)]:
  - loopzero-sdk@13.0.0

## 4.2.4

### Patch Changes

- Updated dependencies [[`dfdc0b9`](https://github.com/getloopscale/loopzero-sdk/commit/dfdc0b92a774181aab639c9aac6d8381c91e7599), [`7f3444c`](https://github.com/getloopscale/loopzero-sdk/commit/7f3444c6a9856daa1a0d4c23988ec153982aa96e), [`7085d65`](https://github.com/getloopscale/loopzero-sdk/commit/7085d65691867a24f453498127121666b0d41b77), [`c924cc7`](https://github.com/getloopscale/loopzero-sdk/commit/c924cc74ec2920e802c15509798a4afda9d68355), [`fa84ef1`](https://github.com/getloopscale/loopzero-sdk/commit/fa84ef1af9aa0bfac95c6030fb5d955e580b74f1)]:
  - loopzero-sdk@12.0.0

## 4.2.3

### Patch Changes

- Updated dependencies [[`5c4c15a`](https://github.com/getloopscale/loopzero-sdk/commit/5c4c15a0f634c069d61b5e0280b6fc8e31fad349), [`5ab5533`](https://github.com/getloopscale/loopzero-sdk/commit/5ab5533bc0819b9f607738e715c619b35df1fd85), [`a1919db`](https://github.com/getloopscale/loopzero-sdk/commit/a1919dbf279c21777190757d8676ea72cb1d77a7), [`7e4756b`](https://github.com/getloopscale/loopzero-sdk/commit/7e4756b003fcbbff6de823e9951e4206dbaeb46e), [`3a7bd5a`](https://github.com/getloopscale/loopzero-sdk/commit/3a7bd5ae9895c07a9c24af6004f333be2c3f6998), [`9f1356b`](https://github.com/getloopscale/loopzero-sdk/commit/9f1356b263e5185c898a139e0994bd620c78e700)]:
  - loopzero-sdk@11.0.0

## 4.2.2

### Patch Changes

- Updated dependencies [[`4af5a9e`](https://github.com/getloopscale/loopzero-sdk/commit/4af5a9ee1bed97e9a41ac719789bac0f05ae2939), [`b091ca2`](https://github.com/getloopscale/loopzero-sdk/commit/b091ca2baa84295face7df3d592940fe9497369d)]:
  - loopzero-sdk@10.0.0

## 4.2.1

### Patch Changes

- Updated dependencies [[`f836198`](https://github.com/getloopscale/loopzero-sdk/commit/f8361986f4366174486f903a8eea29abd1376cff)]:
  - loopzero-sdk@9.0.0

## 4.2.0

### Minor Changes

- [#1471](https://github.com/getloopscale/loopzero-sdk/pull/1471) [`7884ffb`](https://github.com/getloopscale/loopzero-sdk/commit/7884ffbe11f78a09083a663ef82e0b12b18be590) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - Add `loopzero-acp/client`: `connectAcpAgent` spawns an ACP agent and drives it through the ACP SDK's `ClientSideConnection` (streamed prompt updates, permission callback, `session/cancel` on abort, process-group cleanup). Commands resolve on absolute `PATH` entries only and `process.env` is never inherited. Also exports `AcpAgentSpawnError`.

## 4.1.3

### Patch Changes

- Updated dependencies [[`616082e`](https://github.com/getloopscale/loopzero-sdk/commit/616082e1a6426e7c8fd6a02ab0a48ee117b88cc6), [`24110d0`](https://github.com/getloopscale/loopzero-sdk/commit/24110d0406c4f0e595acac568d84ca1d281bc725), [`30fabe6`](https://github.com/getloopscale/loopzero-sdk/commit/30fabe699a6efd189555ae77545256a2f0599ea7), [`30fabe6`](https://github.com/getloopscale/loopzero-sdk/commit/30fabe699a6efd189555ae77545256a2f0599ea7)]:
  - loopzero-sdk@8.0.0

## 4.1.2

### Patch Changes

- Updated dependencies [[`3365e10`](https://github.com/getloopscale/loopzero-sdk/commit/3365e10f1889a962111fb7956aed017ce5bc9a5e), [`3467c6c`](https://github.com/getloopscale/loopzero-sdk/commit/3467c6c4e200c79eb2d494f8e75bf6beb06b7984), [`273b354`](https://github.com/getloopscale/loopzero-sdk/commit/273b354228b661473a2b7bb3e0eb87db0c6f8505), [`70eed5a`](https://github.com/getloopscale/loopzero-sdk/commit/70eed5a1c78cfdc693e6fbd032834471efde4c38), [`9b7c142`](https://github.com/getloopscale/loopzero-sdk/commit/9b7c142637e0944e7124851b47167b2835bbe899), [`2e0b1af`](https://github.com/getloopscale/loopzero-sdk/commit/2e0b1afa300d46baa9f098a423f31e2908a0a59b), [`52ed77d`](https://github.com/getloopscale/loopzero-sdk/commit/52ed77dee461a07c94535915659c76071850f79a), [`f327fe1`](https://github.com/getloopscale/loopzero-sdk/commit/f327fe1b27f033765cfae46481d2c2a9ce6b0fcf), [`2f79474`](https://github.com/getloopscale/loopzero-sdk/commit/2f79474d61f1e5198fcfed7fe03765be5e09752d), [`422629d`](https://github.com/getloopscale/loopzero-sdk/commit/422629d43b7d261c4f8ae0ad02305af55091ee81), [`48205d6`](https://github.com/getloopscale/loopzero-sdk/commit/48205d688a87831bf6c1f16be3f03a524a1cada3), [`20bbcdb`](https://github.com/getloopscale/loopzero-sdk/commit/20bbcdb58b2f53153f484d7f0ad2f46dccb2bdb7), [`e476785`](https://github.com/getloopscale/loopzero-sdk/commit/e47678530db226342f7097827f9315bbf317965b)]:
  - loopzero-sdk@7.0.0

## 4.1.1

### Patch Changes

- Updated dependencies [[`0312049`](https://github.com/getloopscale/loopzero-sdk/commit/03120492204a1db8ac0d2b4779e10119264c9f13), [`cd71b80`](https://github.com/getloopscale/loopzero-sdk/commit/cd71b80eba1c27c39490d38a12060929de02dad4), [`0970314`](https://github.com/getloopscale/loopzero-sdk/commit/0970314edc9d11174c9759641b2c63fe35f0ab83), [`5fe79be`](https://github.com/getloopscale/loopzero-sdk/commit/5fe79be6f3c0e28eabcfceed07092185eb721cd6), [`d2a7000`](https://github.com/getloopscale/loopzero-sdk/commit/d2a70005daf4008ff830de82b7cd4863680cd11b), [`18b1e2d`](https://github.com/getloopscale/loopzero-sdk/commit/18b1e2d4e8e6d41adc98e62efe395f26e4f1c90d), [`dc51bf2`](https://github.com/getloopscale/loopzero-sdk/commit/dc51bf231ab50000eadf57f77453c4179a9abf0d), [`b32a3f5`](https://github.com/getloopscale/loopzero-sdk/commit/b32a3f591a37bf53518ed84754f76e4834bc31b2), [`dc51bf2`](https://github.com/getloopscale/loopzero-sdk/commit/dc51bf231ab50000eadf57f77453c4179a9abf0d), [`656181b`](https://github.com/getloopscale/loopzero-sdk/commit/656181be34a3b6234a28330dd2a37a528616d809), [`96f9b46`](https://github.com/getloopscale/loopzero-sdk/commit/96f9b46ea1c590046e3bea92b773b49bcaa2f448), [`96f9b46`](https://github.com/getloopscale/loopzero-sdk/commit/96f9b46ea1c590046e3bea92b773b49bcaa2f448), [`d699f50`](https://github.com/getloopscale/loopzero-sdk/commit/d699f504ebd2e7c6ba8a2d0a87efe360f59765f0), [`4a8c1d4`](https://github.com/getloopscale/loopzero-sdk/commit/4a8c1d4c22c5a72f17e488466926a0d2126cb762), [`a613a6d`](https://github.com/getloopscale/loopzero-sdk/commit/a613a6d68e4e7bd349665ca1dfc07127b081484f), [`c0a23b3`](https://github.com/getloopscale/loopzero-sdk/commit/c0a23b37c261bc740a6b71619f6249548a7c6a46), [`378b855`](https://github.com/getloopscale/loopzero-sdk/commit/378b85541c9f8cb51122d8aa59e064da3013aee8), [`bf5b17e`](https://github.com/getloopscale/loopzero-sdk/commit/bf5b17e53be219cfb848fb53f9a0624332c7936b), [`974277b`](https://github.com/getloopscale/loopzero-sdk/commit/974277b6b781de2b390463a05221d26d4fcb6c3a), [`88604c7`](https://github.com/getloopscale/loopzero-sdk/commit/88604c71de235aa960e79a52428b474b1454411b), [`a85e847`](https://github.com/getloopscale/loopzero-sdk/commit/a85e84774873f4b62c36f3f826c7836ba756cb65), [`a85e847`](https://github.com/getloopscale/loopzero-sdk/commit/a85e84774873f4b62c36f3f826c7836ba756cb65), [`ef69798`](https://github.com/getloopscale/loopzero-sdk/commit/ef69798bc4ab6d5632ff265074a8163a2c7c7fec), [`fa3e29c`](https://github.com/getloopscale/loopzero-sdk/commit/fa3e29c6d2bbff097dbd484e1045e46b74644bb8), [`91edaec`](https://github.com/getloopscale/loopzero-sdk/commit/91edaec0131a8af18570bbfc1b3e1ebf4d011c37), [`5d9ab84`](https://github.com/getloopscale/loopzero-sdk/commit/5d9ab84e2fb90374e5ec03f8ff268610c45a7433), [`712e132`](https://github.com/getloopscale/loopzero-sdk/commit/712e1327974dc2e8c1f9889e2b2f2aaa3c50319e), [`237b277`](https://github.com/getloopscale/loopzero-sdk/commit/237b277377f90551e159d4b07aba2baab1398a66), [`272eea6`](https://github.com/getloopscale/loopzero-sdk/commit/272eea648d7654f41ce916410d95ccbc5a97a6a6), [`ef69798`](https://github.com/getloopscale/loopzero-sdk/commit/ef69798bc4ab6d5632ff265074a8163a2c7c7fec)]:
  - loopzero-sdk@6.0.0

## 4.1.0

### Minor Changes

- [#1302](https://github.com/getloopscale/loopzero-sdk/pull/1302) [`60a12a3`](https://github.com/getloopscale/loopzero-sdk/commit/60a12a385d90455a642cc6f296700d092f758951) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - `serveAcp` now accepts any `AgentLike` (or a factory returning one) instead of requiring a full `SDKAgent`; `dispose` is optional, and `session/new` now fails closed with `permission_enforcement_unavailable` when `ask`/`deny` cannot be enforced ([#1019](https://github.com/getloopscale/loopzero-sdk/issues/1019)).

## 4.0.3

### Patch Changes

- [#1124](https://github.com/getloopscale/loopzero-sdk/pull/1124) [`bc3f575`](https://github.com/getloopscale/loopzero-sdk/commit/bc3f575ed01dbd008c3248fdc0d4670673ad6a83) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - fix(acp): a tool that failed now reaches the host as `failed` instead of `completed`, because the SDK now reports `status: "error"` for it

## 4.0.2

### Patch Changes

- [#763](https://github.com/getloopscale/loopzero-sdk/pull/763) [`473616d`](https://github.com/getloopscale/loopzero-sdk/commit/473616d2585f11c9c2878a47e17665111279388a) Thanks [@getloopscale](https://github.com/getloopscale)! - `loopzero-acp` and `loopzero-sdk-handoff` keep answering in their protocol when the consumer's agent was created with `throwOnError: true`. When a failed run's `run.wait()` rejects, the ACP handler picks the stop reason from the rejected error's own canonical code (`metadata.code`, else `code`), and the handoff dispatcher replies with `(Handoff target <id> returned status=error: <message>)` using the error's message. This is close to what a resolved error run produces, but not identical: when the run's detail code came from another writer (`agent_loop_failed`, for instance), the error's own code and message are used instead. Any rejection from a run whose status is not `"error"`, such as an abort or an output-processor failure on a finished run, propagates unchanged.
  
  `loopzero-sdk`: a failed run's `result.error.cause` is now always a `LoopZeroAgentError`, and `RunErrorDetail.cause` is typed that way. A failure with no SDK error behind it (a budget denial, the iteration limit, a hook, a cloud run failure, a non-SDK exception) carries an `UnknownAgentError` with the run's message and code, holding the original value at its own `cause`. `result.error.message` and `result.error.code` are unchanged.
  
  `AgentOptions.throwOnError` now reaches the run itself, as its doc comment promised. `run.wait()` rejects with `result.error.cause`, and so do `agent.generate`, `agent.fork` and `agent.runToCompletion`. `agent.runUntil` and `agent.streamToCompletion` throw it from their iterator, and `Agent.batch` returns it as the failed item's `error`. A workflow `agentStep`, a cron task and an `Eval` row keep recording the failure, now with the typed error's class name, code or message. `Agent.prompt` still rejects with `AgentRunError`, whose `cause` is the typed error. Cancelled and finished runs still resolve, the `postRun` hook still fires on a failed run, and a run nobody awaits raises no unhandled rejection.

## 4.0.1

## 4.0.1-next.1

### Patch Changes

- Updated dependencies [667bd3d]
- Updated dependencies [edfa59c]
- Updated dependencies [4415f83]
- Updated dependencies [9181434]
- Updated dependencies [edfa59c]
- Updated dependencies [edfa59c]
- Updated dependencies [4be7411]
- Updated dependencies [24fb692]
- Updated dependencies [edfa59c]
- Updated dependencies [912e3b9]
- Updated dependencies [374dd5f]
- Updated dependencies [16a996f]
- Updated dependencies [667bd3d]
- Updated dependencies [63617cd]
- Updated dependencies [edfa59c]
- Updated dependencies [edfa59c]
- Updated dependencies [926cb81]
- Updated dependencies [7f91326]
- Updated dependencies [edfa59c]
- Updated dependencies [243bd2c]
- Updated dependencies [edfa59c]
- Updated dependencies [ba6549f]
- Updated dependencies [edfa59c]
- Updated dependencies [374dd5f]
- Updated dependencies [374dd5f]
- Updated dependencies [21be5cb]
- Updated dependencies [edfa59c]
- Updated dependencies [5d174f2]
- Updated dependencies [0c4df84]
- Updated dependencies [618cd02]
- Updated dependencies [edfa59c]
- Updated dependencies [d1182ae]
- Updated dependencies [31fea8f]
- Updated dependencies [691d8e6]
- Updated dependencies [1499923]
- Updated dependencies [0ceeddc]
- Updated dependencies [f64ab2b]
- Updated dependencies [558dd30]
- Updated dependencies [94722e8]
- Updated dependencies [6aeeadb]
- Updated dependencies [7f2bce4]
- Updated dependencies [edfa59c]
- Updated dependencies [266ffc8]
- Updated dependencies [e0a1ab9]
- Updated dependencies [edfa59c]
  - loopzero-sdk@5.0.0-next.1

## 4.0.1-next.0

### Patch Changes

- Updated dependencies [01630ec]
  - loopzero-sdk@4.63.4-next.0

## 4.0.0

### Major Changes

- 2c33d98: `AcpServerOptions.info` is now advertised in the `initialize` handshake, and two inert capability
  fields are removed.

  `info` was accepted, typed, and documented as advertised — and read by nothing. It is now sent as
  `InitializeResponse.agentInfo`, the protocol slot that matches its shape. It is omitted when you do
  not supply one: defaulting to this package's own metadata would label every agent as the adapter
  serving it, and a name that is confidently wrong is worse for a host to display than one that is
  absent.

  **Breaking:** `AcpCapabilities.forkSession` and `AcpCapabilities.listSessions` are removed.
  `AgentCapabilities` has no slot for either at `@agentclientprotocol/sdk@0.22.1` — neither name
  appears in its schema — and neither gated anything: `session/fork` is refused unconditionally and
  `session/list` is answered regardless. Setting them never did anything; removing them says so at
  compile time.

### Minor Changes

- 92a9d6a: `InvalidAgentError` is now exported from `loopzero-acp`.

  It is the single startup failure of `serveAcp` and its documented name, but it was not on the
  package's public surface, so a consumer could neither `import` it nor `instanceof` it — leaving
  `err.name` string-matching as the only way to tell a bad `agent` from any other rejection. The
  package's other named error, `PromptTooLargeError`, was already exported "so that text has a named
  origin"; both have the same justification.

### Patch Changes

- 2ba468b: `session/cancel` no longer kills the session.

  The session owned exactly one `AbortController`, created at session creation and never replaced, so
  cancelling one turn handed every later prompt on that session an already-aborted signal. ACP hosts
  routinely cancel a turn and then prompt again: the agent silently stopped answering while the host
  stayed connected and the session stayed listed.

  The abort scope is now armed per turn, which is what `session/cancel` means — the host stops the
  answer being written, not the conversation. Cancelling the turn in flight still works.

- e3f2a82: Public-API documentation reviewed file by file, and corrected wherever it disagreed
  with the code. The docblocks ship in the `.d.ts`, so these read as behaviour changes
  in an editor even though no behaviour changed.

  The corrections that change what a caller would do:

  - **`sdk-cache` documented its own premise backwards.** The header example labelled a
    semantic hit as if it avoided the provider call. `asPlugin()` returns the cached
    answer as `recalledContext`, which the agent loop injects as a `<memory-context>`
    block _before_ the prompt — the request still goes to the provider. The two modes
    are now labelled separately, with a table saying which one short-circuits and which
    one seeds.
  - **`sdk-handoff`'s five error classes said "throw".** Under the plugin wiring the
    handler never throws; every failure becomes a tool result `{"ok":false,…}` handed
    back to the model. Each class now says where it is actually observable. The header
    also told readers to `import { Handoff } from "loopzero-sdk"`, from which it was
    extracted.
  - **`sdk-budget`'s `charge()` claimed idempotency across concurrent calls.** The mutex
    serialises, it does not deduplicate: two identical calls record twice. Related, and
    newly documented: with `maxUsd` set, a model missing from the pricing table denies
    every request rather than passing it — and the table matches by exact string, so
    `"openai/gpt-4o"` does not match `"gpt-4o"`.
  - **The three `memory-*` adapters advertised an env-var fallback they do not read**,
    and their peer dependencies are required rather than optional. Their behavioural
    differences are now stated where they break the "interchangeable adapter"
    assumption — honcho ignores `k` and always throws on `delete`; mem0 recalls across
    sessions by design; supermemory ignores `sessionId` entirely.
  - **`sdk-memory`'s `truncated` flag was documented as its own inverse**, and its
    dreaming sweep claimed a mutex it never takes against the writer it names.
  - **`sdk-tools`** corrected `run_vitest`'s unreachable `no_vitest` code, `truncation`'s
    replacement-character claim, and two return shapes missing a live error code.
  - **`acp`/`cli`** corrected sixteen statements including a named error class that is
    not the one raised, a handler documented as calling `fork()` that refuses
    unconditionally, handlers described as pure that mint ids and mutate a store, a
    config loader credited to Zod in a package that does not import it, and a `--force`
    scaffold described as atomic that deletes the destination before the rename.

  Undocumented public symbols were documented across every package, with each claim
  checked against the implementation rather than inferred from the name.

- e368fc1: Every published declaration file now compiles without `skipLibCheck` (#345). The
  DTS rollup emitted symbols as a re-export from a chunk while omitting them from
  that chunk's `import`, and dropped type-only imports from external packages —
  leaving 51 unresolved references across ten of the twelve packages. Nothing broke
  at runtime, and `tsc` stayed green for anyone with `skipLibCheck` on, but a
  consumer running type-aware lint saw every type reached through one degrade to
  `error`.

  The declarations are repaired at build time from the compiler's own diagnostics.
  No source or API change.

- 29ebaa1: Three places where a value was reported that nobody had actually selected.

  **An empty `POSTHOG_API_KEY` no longer masks a valid `POSTHOG_PROJECT_API_KEY`.** The adapter read
  `POSTHOG_API_KEY ?? POSTHOG_PROJECT_API_KEY`, and `??` treats `""` as present. Leaving a variable
  blank in a `.env` or a CI config is the ordinary way to say "unset", so a blank primary key silently
  disabled telemetry while a working key sat in the sibling variable — and telemetry going quiet is the
  one failure that reports itself as nothing at all. Empty and whitespace-only values now fall through.
  The same trap on `POSTHOG_HOST` is closed with it.

  **The provider inspector reports the model the route resolves to.** `extractModelName` documented
  itself as surfacing the name from the prefix split and instead returned a hard-coded default, so a
  route configured as `anthropic:claude-opus-4` with no explicit `route.model` reported
  `claude-3-7-sonnet`. That field exists to let a caller confirm which model a route resolves to; a
  wrong answer there is worse than no answer, because it is indistinguishable from a right one. The
  name is now derived from the model id the route actually carries, and the default-model lookup that
  produced the literal is deleted rather than left as a decoy.

  **An errored ACP run no longer reaches the client as `end_turn`.** The stop-reason mapping fell
  through to `end_turn` for any run status it did not recognise, so a failure was reported over the
  wire as an ordinary completed turn — invisible to every ACP client, which is the swallowed-error
  shape the project's error-handling rules forbid by name. The protocol's `StopReason` has no error
  value, so an unmapped status now surfaces through the JSON-RPC error channel the handler already uses
  for every other failure, with a message naming the status that was not mapped. A dead branch
  returning `end_turn` twice is removed in the same pass.

- 1ac974f: **`loopzero-sdk-pty` declares its licence.** Every published version up to now shipped with no `license` field in the manifest. npm reads the field, not the directory, so the tarball was all-rights-reserved to whoever installed it — the terms were sitting in the `LICENSE` file it already shipped, saying nothing. The field now says `Apache-2.0`, which is what that file has always been and what all eleven sibling packages declare.

  **Four packages now ship the licence they declare.** `loopzero-cli`, `loopzero-memory-honcho`, `loopzero-memory-mem0` and `loopzero-memory-supermemory` declared `Apache-2.0` and listed `LICENSE` in `files`, and no such file existed. npm omits a declared-but-absent path in silence, so every published tarball asserted the licence while carrying none of its terms — and §4(a) requires a copy to travel with the distribution. The file is there now, byte-identical to the one the other packages ship.

  **Six packages complete the rest of their published metadata.** Each field is here for what its absence costs a consumer:

  - `homepage` and `bugs` — the npm page renders both; without them someone who hits a defect has no route back to the project.
  - `engines.node` — npm warns on an unsupported runtime only when the range is declared. `loopzero-sdk-pty` declared none, so a Node 18 install failed later and somewhere unrelated.
  - `sideEffects` — a bundler keeps every module of a package that stays silent. Declared only after checking: a clean scan of each built ESM entry found zero top-level statements, the residual hits being closing tokens of declarations. `loopzero-sdk` keeps its path-array form, which is the honest shape for a package whose agent entry registers on import.
  - `publishConfig.access` — a scoped package defaults to `restricted`. Three declared none and reached npm public only because the release flow supplied the flag; the manifest states it now instead of depending on how it is invoked.
  - `loopzero-sdk-pty` also ships its `CHANGELOG.md`, which existed on disk and was absent from `files`.

  The gate that should have caught any of this covered three packages out of twelve, by way of a hand-written list. It now derives the list from `packages/`, asserts the whole contract, and fails when the sweep discovers nothing rather than passing by having nothing to check.

- e699569: **The repository moved to the official `getloopscale` organization.** Every `repository`, `bugs` and `homepage` field now points there, along with the README, `CONTRIBUTING.md`, `SECURITY.md` and the issue templates. Existing clones and any URL already published keep working — GitHub redirects a transferred repository permanently — so this is a correctness fix for the metadata npm renders, not a break.

  **The Apache-2.0 text every package ships was replaced with the official one.** The copy distributed until now had paragraph 4(d) truncated: it read "except as required for describing the origin of the Work and reproducing the content of the NOTICE file", dropping "reasonable and customary use" from the licensed clause. §4(d) governs what a redistributor must do with attribution notices, and the omission narrowed it.

  That matters more than a typo would. The manifests declare the SPDX identifier `Apache-2.0`, which is an assertion that the terms are _the_ Apache-2.0 terms — a licence scanner resolves the identifier and never reads the file. A consumer's compliance review, which does read the file, would find a body that no longer matches the identifier and has no name of its own. Every `LICENSE` in this repository is now byte-identical to the canonical text, with the appendix filled in.

  Nothing else about the terms changed: the licence is the same licence it has always been meant to be, and no package changes what it grants.

- f692988: The reference docs no longer ship inside the package. `node_modules/loopzero-sdk/docs/` is gone, along with the `harness-capability-map.md` and `error-codes.md` files it carried — the `docs` entry was removed from the published `files` list and the build step that generated it was removed with it.

  The exported TypeScript types are now the only reference surface, and they remain the canonical contract: every public primitive carries its import path, signature and JSDoc example, surfaced by your editor. Nothing about the runtime API changed.

  The scaffolded agent context still ships, unchanged, under `claude-template/`.

- c7385d2: Test runs no longer claim every core on the host.

  None of the package configs capped `maxWorkers`, so vitest's default applied: `os.availableParallelism()`,
  one fork per core, each booting a full test environment. The repo's `test` script is
  `turbo run test --filter='./packages/*'`, so that default is paid once per package _concurrently_ —
  nproc forks times turbo's concurrency, on nproc cores. Measured on a 12-thread machine during an
  unrelated investigation, two vitest pools alone were enough to reach load average 33.89 with the
  desktop unusable; a full fan-out is several times that.

  `loopzero-sdk` is the interesting case. B-104 recorded on 2026-08-19 that the `poolOptions.forks.*`
  block was 100% dead in Vitest 4, deleted it, and noted that `fileParallelism: false` was forcing
  `maxWorkers` to 1 unconditionally, so a fork-count knob could not act. B-059 then flipped
  `fileParallelism` to `true` on 2026-08-20, which made the knob able to act again — and nothing
  reintroduced one, so the package silently went back to the uncapped default. That comment has been
  corrected along with the config; it claimed no knob existed, which is no longer true.

  The cap leaves 4 cores free (`Math.max(2, cpus().length - 4)`), scaling with the runner rather than
  hard-coding one machine's core count. It costs no wall-clock: measured in `loopzero-ui`, the full
  suite ran 73.96s at 4 workers against 74.36s at 12, so the parallelism above the cap was already
  noise. Verified as resolved config rather than as file contents — `createVitest` reports
  `maxWorkers: 8` on a 12-thread host, which is the formula, not the default.

  This changes no published behaviour; it is test tooling only. Refs getloopscale/loopzero-ui#51.

## 3.0.2

### Patch Changes

- a3ae640: Declare `repository` so these packages can publish with provenance.

  npm cross-checks a manifest's `repository.url` against the repository recorded in the signed
  provenance statement, and an empty value cannot match — the PUT is refused with E422 after the
  statement has been signed and written to the public transparency log. Six of the twelve publishable
  packages carried an empty field; it went unnoticed because nothing needed it until provenance was
  enabled, and because each package publishes independently, so the release run went red while the
  package everyone was watching succeeded.

  `directory` is set alongside the URL, so the registry links to each package rather than to the
  repository root.

## 3.0.1

### Patch Changes

- 8790f70: Refuse a `workspace:` range before it can reach npm.

  Five of this repo's twelve publishable packages declare internal dependencies as `workspace:^`, which
  is correct on disk and becomes an unrecoverable defect if the publish goes out through a tool that
  does not rewrite it: `pnpm` resolves the protocol while packing, `npm` ships the manifest verbatim.
  A version published that way fails to install for everyone and cannot be corrected — only
  deprecated.

  Every publishable package now runs the guard in `prepublishOnly`, so it fires whichever way the
  publish is invoked, and `pnpm release` runs it once across the repo before `changeset publish`.

  Note for anyone reading a published manifest: the `prepublishOnly` entry points at a path inside
  this repository. It never runs for a consumer — the hook only fires when the package itself is
  published — and guarding the entry point that a hand-run `npm publish` actually uses was worth the
  cosmetic wart of shipping the line.

## 3.0.0

### Patch Changes

- Updated dependencies
  - loopzero-sdk@4.0.0

## 2.0.0

### Patch Changes

- Updated dependencies
  - loopzero-sdk@3.0.0

## 1.0.1

### Patch Changes

- 98ac0d0: Fix a live security defect: the ACP `pre_tool_call` permission veto was never enforced (#68). `installPermissionPlugin` tried to register its veto hook via `pluginManager.register(...)`, but `PluginManager` exposed no `register()` method — only a single-shot `initialize()` that throws when called twice. The call fell through to `void mgr.initialize([plugin])`, whose "called twice" rejection was swallowed, so the permission hook was never aggregated and guarded tools ran **without** the permission check even under `permissionMode: "deny"`/`"ask"`.

  `PluginManager` now exposes `register(plugin)` — a post-init, `general`-only registration that REPLACES a same-named plugin's hooks (idempotent for the per-prompt ACP re-install) instead of appending duplicates. Additionally, `installPermissionPlugin` is now **fail-closed**: when the runtime has no plugin manager (e.g. a CloudAgent) and the mode is `deny`/`ask`, it throws a `ConfigurationError` (`code: "permission_enforcement_unavailable"`) and the ACP prompt is refused — rather than letting tools run ungated while the operator believes they are gated. It is also now `async` and awaits registration, so the veto hook is guaranteed aggregated before the first tool dispatch (no fire-and-forget window).

## 1.0.0

### Patch Changes

- Updated dependencies [b9f30a6]
  - loopzero-sdk@2.0.0

## 2.0.0

### Patch Changes

- Updated dependencies
  - loopzero-sdk@1.3.0

## 1.0.0

### Patch Changes

- Updated dependencies
  - loopzero-sdk@1.2.0

## 0.1.0

### Minor Changes

- Initial release: ACP server adapter for `loopzero-sdk`. ADRs D349-D360.

  **Added:**

  - **`serveAcp({ agent })`** — block on stdio JSON-RPC ACP server until disconnect.
  - **`AgentFactory = (sessionId) => Promise<SDKAgent>`** — per-session isolation (D351).
  - **Session lifecycle handlers** — `initialize`, `newSession`, `loadSession`, `listSessions`, `cancel`, `prompt`.
  - **Stream translator** — maps `SDKMessage` → ACP `SessionUpdate` with exhaustive switch + `never` check (D353).
  - **Tool permission flow** — `pre_tool_call` veto bridges ACP `requestPermission`; modes `ask`/`auto`/`deny` (D355).
  - **Per-session AbortController** — `cancel` fires session abort; passes through to `agent.send` signal (D354).
  - **Prompt size cap** — 2 MiB default; `PromptTooLargeError` exported (D360).
  - **CJS interop** — bin shim and CLI use `mod.default ?? mod` fallback (EC-4).
  - **Cleanup on stdin close** — every active session disposed before `serveAcp` resolves (EC-1).
  - **Permission timeout** — `permissionTimeoutMs` default 60_000; prevents prompt-hang on unresponsive client (EC-2).
  - **Helpful `load_session` error** — "session not found" message hints at `conversationStorage` for serverless (EC-6).
  - **CWD validation** — absolute path resolved before factory invocation (EC-5).
  - **Bin shim** — `npx loopzero-acp` works without installing `loopzero-cli`.
  - **Registry manifest** — `packages/acp/registry/agent.json` for the ACP marketplace.

  **Deferred to v0.2:**

  - `unstable_forkSession` — current SDK fork is a one-shot ephemeral sub-run; proper session split needs `Agent.create()` with parent inheritance (D350).
  - `authenticate` — token/OAuth handshake (D350).
  - JSON-file session persistence (D356).
  - ACP client (calling external ACP agents from inside the SDK).
