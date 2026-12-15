/**
 * The worker against a real LiveKit server, with the native audio library on both sides. Skipped
 * unless `LIVEKIT_TEST_URL` names one, with the placeholder keys `livekit-server --dev` prints:
 *
 *   docker run --rm --network host livekit/livekit-server --dev --bind 127.0.0.1 --node-ip 127.0.0.1
 *   LIVEKIT_TEST_URL=ws://127.0.0.1:7880 pnpm exec vitest run tests/livekit-server.test.ts
 */

import {
  AudioFrame,
  AudioSource,
  AudioStream,
  dispose,
  LocalAudioTrack,
  type RemoteTrack,
  Room,
  RoomEvent,
  TrackPublishOptions,
  TrackSource,
} from "@livekit/rtc-node";
import { AccessToken } from "livekit-server-sdk";
import { afterAll, describe, expect, it } from "vitest";

import { createLiveKitWorker } from "../src/index.js";
import { fakeVoice } from "./fake-voice.js";

const url = process.env.LIVEKIT_TEST_URL ?? "";
const keys = { apiKey: "devkey", apiSecret: "secret" };
const RATE = 24_000;

/** A 440 Hz tone, `ms` long. */
function tone(ms: number): Int16Array {
  const step = (2 * Math.PI * 440) / RATE;
  return Int16Array.from({ length: (RATE * ms) / 1000 }, (_, i) => 12_000 * Math.sin(i * step));
}

const peak = (samples: Int16Array): number =>
  samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);

describe.skipIf(url === "")("a LiveKit server", () => {
  afterAll(() => dispose());

  it("carries a person's audio to the voice and the voice's audio back", async () => {
    const { voice, emit } = fakeVoice();
    // The voice answers with what it hears.
    voice.send.mockImplementation((audio) => {
      emit({ type: "audio", audio: audio.slice(), itemId: "a1" });
    });
    const errors: Error[] = [];
    const worker = createLiveKitWorker({
      url,
      ...keys,
      voiceFor: () => voice,
      onError: (error) => errors.push(error),
    });
    const roomName = `bridge-${process.pid}-${Date.now()}`;
    const agent = await worker.join(roomName);
    expect(await worker.join(roomName)).toBe(agent);
    expect(worker.rooms()).toEqual([roomName]);

    const token = new AccessToken(keys.apiKey, keys.apiSecret, { identity: "ana" });
    token.addGrant({ roomJoin: true, room: roomName });
    const person = new Room();
    const heard = new Promise<AudioStream>((resolve) => {
      person.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) =>
        resolve(new AudioStream(track, { sampleRate: RATE, numChannels: 1 })),
      );
    });
    await person.connect(url, await token.toJwt(), { autoSubscribe: true, dynacast: false });
    const source = new AudioSource(RATE, 1);
    await person.localParticipant?.publishTrack(
      LocalAudioTrack.createAudioTrack("microphone", source),
      new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }),
    );
    const speaking = (async () => {
      const samples = tone(100);
      for (let i = 0; i < 30; i++) {
        await source.captureFrame(new AudioFrame(samples, RATE, 1, samples.length));
      }
    })();

    let loudest = 0;
    for await (const frame of await heard) {
      loudest = Math.max(loudest, peak(frame.data));
      if (loudest > 6_000) break;
    }
    await speaking;
    expect(loudest).toBeGreaterThan(6_000);

    await person.disconnect();
    expect(await agent.ended).toBe("participant_left");
    expect(voice.close).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
    await worker.close();
    await expect(worker.join(roomName)).rejects.toMatchObject({ code: "worker_closed" });
  }, 30_000);

  it("closes the voice when the room refuses the agent", async () => {
    const { voice } = fakeVoice();
    const worker = createLiveKitWorker({
      url,
      ...keys,
      apiSecret: "wrong",
      voiceFor: () => voice,
    });

    await expect(worker.join("refused")).rejects.toThrow();
    expect(voice.close).toHaveBeenCalled();
    expect(worker.rooms()).toEqual([]);
  }, 30_000);
});
