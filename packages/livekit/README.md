# loopzero-livekit

Puts a realtime voice of [`loopzero-sdk-tools`](https://www.npmjs.com/package/loopzero-sdk-tools) in a
[LiveKit](https://livekit.io) room. The agent joins as a participant, hears one person and answers on an
audio track of its own, calling your tools along the way.

```bash
npm install loopzero-livekit loopzero-sdk loopzero-sdk-tools
```

```ts
import { createLiveKitWorker } from "loopzero-livekit";
import { createOpenAiRealtimeVoice } from "loopzero-sdk-tools/voice";

const worker = createLiveKitWorker({
  url: process.env.LIVEKIT_URL ?? "",
  apiKey: process.env.LIVEKIT_API_KEY ?? "",
  apiSecret: process.env.LIVEKIT_API_SECRET ?? "",
  voiceFor: () =>
    createOpenAiRealtimeVoice({
      apiKey: process.env.OPENAI_API_KEY ?? "",
      model: "gpt-realtime-2.1",
      instructions: "You answer questions about orders.",
      tools: [findOrder],
    }),
  onError: (error, roomName) => console.error(roomName, error),
});

const agent = await worker.join("support-42");
console.log(await agent.ended); // "participant_left"
```

`join` is yours to call: from the route that gives a visitor their room token, or from a LiveKit webhook
such as `room_started`. Joining a room an agent is already in returns that agent.

## What happens in the room

- The agent listens to the first person with a microphone, or to `join(roomName, { participant })`. One
  agent hears one person; it does not mix a meeting.
- When the person speaks over an answer, the audio not played yet is dropped and the model is told how
  much was heard.
- The agent leaves when that person leaves, when the room ends, when the voice's connection ends or when
  audio fails. `agent.ended` says which, and `onError` gets the causes.
- `worker.close()` takes every agent out. Call it on shutdown.

Tools run in your process, without an agent's hooks, permissions or budget. Pass only what the person in
the room may do.

## Inside a worker of your own

`bridgeLiveKitRoom({ room, voice })` takes a `Room` of `@livekit/rtc-node` and a voice, both connected.
Use it when something else decides which room to enter, such as a LiveKit Agents worker.

## Checks

The audio path is tested against `livekit-server` 1.14.0 in development mode. A room on LiveKit Cloud and
a phone call have not been tried.
