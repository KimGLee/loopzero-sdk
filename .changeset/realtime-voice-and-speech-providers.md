---
"loopzero-sdk-tools": minor
---

A realtime voice and three speech providers in `loopzero-sdk-tools/voice` ([#50](https://github.com/getloopscale/loopzero-sdk/issues/50)). `createOpenAiRealtimeVoice` holds a spoken conversation with one of OpenAI's realtime models over a WebSocket and runs the same tools an agent has when the model calls them. `createElevenLabsSpeechSynthesizer`, `createAzureSpeechSynthesizer` and `createGoogleSpeechSynthesizer` plug into `createTextToSpeechTool` like the OpenAI-compatible one. `VoiceProviderFailure.operation` can now be `"realtime"`.
