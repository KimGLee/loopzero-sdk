---
"loopzero-sdk": patch
---

A local run with no usable credential fails with a typed error. A resumed agent whose key was not passed again, and a Bedrock or Vertex agent with no login, used to finish with a canned answer and send no request. Canned answers are only for `loopzero_test_*` keys ([#75](https://github.com/getloopscale/loopzero-sdk/issues/75), [#97](https://github.com/getloopscale/loopzero-sdk/issues/97)). On Vertex, the path in `GOOGLE_APPLICATION_CREDENTIALS` is no longer sent as the bearer token ([#97](https://github.com/getloopscale/loopzero-sdk/issues/97)).
