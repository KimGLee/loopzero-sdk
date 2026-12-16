---
"loopzero-sdk": patch
---

`LocalFilesystem.writeFile` runs one write per path at a time, so of two writes holding the same `expectedMtime` one lands and the other throws `StaleFileError`. Both used to succeed and one change was lost ([#93](https://github.com/getloopscale/loopzero-sdk/issues/93)).
