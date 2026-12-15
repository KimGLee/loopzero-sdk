import { describe, expect, it, vi } from "vitest";

import { type BridgeRoom, bridge, type RoomMicrophone, type RoomSpeaker } from "../src/bridge.js";
import { fakeVoice } from "./fake-voice.js";

/** A room with no LiveKit behind it. The speaker plays only when the test says so. */
function fakeRoom() {
  const microphones = new Set<(microphone: RoomMicrophone) => void>();
  const leaves = new Set<(identity: string | undefined) => void>();
  const played: Int16Array[] = [];
  let queued = 0;
  const speaker = {
    play: vi.fn(async (samples: Int16Array) => {
      played.push(samples);
      queued += samples.length / 24;
    }),
    queuedMs: () => queued,
    clear: vi.fn(() => {
      queued = 0;
    }),
    close: vi.fn(async () => undefined),
  } satisfies RoomSpeaker;
  const room = {
    onMicrophone: (listener) => {
      microphones.add(listener);
      return () => microphones.delete(listener);
    },
    onLeave: (listener) => {
      leaves.add(listener);
      return () => leaves.delete(listener);
    },
    speaker: vi.fn(async () => speaker),
    leave: vi.fn(async () => undefined),
  } satisfies BridgeRoom;
  /** Someone turns on a microphone; returns what they say into it. */
  const unmute = (identity: string) => {
    let controller!: ReadableStreamDefaultController<Int16Array>;
    const cancel = vi.fn();
    const stream = new ReadableStream<Int16Array>({
      start: (c) => {
        controller = c;
      },
      cancel,
    });
    for (const listener of microphones) listener({ identity, open: () => stream });
    return {
      say: (...samples: number[]) => controller.enqueue(Int16Array.from(samples)),
      controller,
      cancel,
    };
  };
  return {
    room,
    speaker,
    played,
    unmute,
    leave: (identity?: string) => {
      for (const listener of leaves) listener(identity);
    },
    /** `ms` of the queued audio came out of the speaker. */
    advance: (ms: number) => {
      queued = Math.max(0, queued - ms);
    },
  };
}

const pcm = (ms: number) => new Uint8Array(ms * 48);

describe("bridge", () => {
  it("livekit bridge forwards room audio to the realtime voice and back", async () => {
    const { voice, emit } = fakeVoice();
    const { room, played, unmute } = fakeRoom();
    await bridge({ room, voice });

    unmute("ana").say(1, -2);
    await vi.waitFor(() => expect(voice.send).toHaveBeenCalledTimes(1));
    expect([...(voice.send.mock.calls[0]?.[0] ?? [])]).toEqual([1, 0, 254, 255]);

    emit({ type: "audio", audio: Uint8Array.from([5, 0, 6, 0]), itemId: "a1" });
    await vi.waitFor(() => expect(played).toHaveLength(1));
    expect([...(played[0] ?? [])]).toEqual([5, 6]);
    expect(room.speaker).toHaveBeenCalledWith(24_000);
  });

  it("drops the rest of the answer when the person speaks over it, and says how much was heard", async () => {
    const { voice, emit } = fakeVoice();
    const { room, speaker, advance } = fakeRoom();
    await bridge({ room, voice });

    emit({ type: "audio", audio: pcm(100), itemId: "a0" });
    await vi.waitFor(() => expect(speaker.play).toHaveBeenCalledTimes(5));
    advance(100);
    emit({ type: "audio", audio: pcm(500), itemId: "a1" });
    await vi.waitFor(() => expect(speaker.play).toHaveBeenCalledTimes(30));
    advance(180);
    emit({ type: "speech_started" });

    expect(speaker.clear).toHaveBeenCalledTimes(1);
    expect(voice.interrupt).toHaveBeenCalledWith({ playedMs: 180 });

    emit({ type: "speech_started" });
    expect(voice.interrupt).toHaveBeenCalledTimes(1);
  });

  it("listens to one person, and to the same person again after a new microphone", async () => {
    const { voice } = fakeVoice();
    const { room, unmute } = fakeRoom();
    await bridge({ room, voice });

    const first = unmute("ana");
    unmute("bia").say(9);
    const second = unmute("ana");
    second.say(7);

    await vi.waitFor(() => expect(voice.send).toHaveBeenCalledTimes(1));
    expect([...(voice.send.mock.calls[0]?.[0] ?? [])]).toEqual([7, 0]);
    expect(first.cancel).toHaveBeenCalledTimes(1);
  });

  it("waits for the participant it was told to listen to", async () => {
    const { voice } = fakeVoice();
    const { room, unmute, leave } = fakeRoom();
    const agent = await bridge({ room, voice, participant: "bia" });

    unmute("ana").say(1);
    leave("ana");
    unmute("bia").say(2);
    await vi.waitFor(() => expect(voice.send).toHaveBeenCalledTimes(1));
    expect([...(voice.send.mock.calls[0]?.[0] ?? [])]).toEqual([2, 0]);

    leave("bia");
    expect(await agent.ended).toBe("participant_left");
  });

  it("leaves once, closing the voice and the room, whatever ends it first", async () => {
    for (const [reason, act] of [
      ["room_ended", (parts) => parts.leave()],
      ["voice_ended", (parts) => parts.emit({ type: "closed", code: 1000, reason: "" })],
      ["closed", (_parts, agent) => void agent.close()],
    ] as [
      string,
      (parts: ReturnType<typeof setup>, agent: Awaited<ReturnType<typeof bridge>>) => void,
    ][]) {
      const parts = setup();
      const agent = await bridge({ room: parts.room, voice: parts.voice });
      const microphone = parts.unmute("ana");
      act(parts, agent);
      expect(await agent.ended).toBe(reason);
      await agent.close();
      expect(parts.voice.close).toHaveBeenCalledTimes(1);
      expect(parts.room.leave).toHaveBeenCalledTimes(1);
      expect(parts.speaker.close).toHaveBeenCalledTimes(1);
      expect(microphone.cancel).toHaveBeenCalledTimes(1);
    }
    function setup() {
      return { ...fakeVoice(), ...fakeRoom() };
    }
  });

  it("reports a broken microphone, a broken speaker and the voice's own errors", async () => {
    const onError = vi.fn();
    const first = { ...fakeVoice(), ...fakeRoom() };
    const listening = await bridge({ room: first.room, voice: first.voice, onError });
    first.unmute("ana").controller.error(new Error("track lost"));
    expect(await listening.ended).toBe("failed");
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      code: "listen_failed",
      cause: new Error("track lost"),
    });

    const second = { ...fakeVoice(), ...fakeRoom() };
    second.speaker.play.mockRejectedValueOnce(new Error("no device"));
    const speaking = await bridge({ room: second.room, voice: second.voice, onError });
    second.emit({ type: "audio", audio: pcm(20), itemId: "a1" });
    expect(await speaking.ended).toBe("failed");
    expect(onError.mock.calls[1]?.[0]).toMatchObject({ code: "playback_failed" });
  });
});
