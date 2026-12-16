---
"loopzero-sdk-handoff": patch
---

A transfer back to an agent still waiting in the chain (A to B, then B back to A) no longer hangs every run in the chain. A real agent runs one send at a time and A is still running the send that started the chain, so the transfer is refused with `HandoffPairLoopError`, which now carries the chain in `waitingChain`. In the tool wirings the receiver's model gets it as a failed call and can answer by itself ([#145](https://github.com/getloopscale/loopzero-sdk/issues/145)).
