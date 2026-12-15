/** A LiveKit `Room` as the {@link BridgeRoom} the bridge works on. */

import {
  AudioFrame,
  AudioSource,
  AudioStream,
  LocalAudioTrack,
  type RemoteTrack,
  type Room,
  RoomEvent,
  TrackKind,
  TrackPublishOptions,
  TrackSource,
} from "@livekit/rtc-node";
import type { RealtimeVoice } from "loopzero-sdk-tools/voice";

import { type BridgeRoom, bridge, type LiveKitAgent, type RoomSpeaker } from "./bridge.js";

/** How much audio the speaker holds: enough to ride out a late event loop turn. */
const SPEAKER_QUEUE_MS = 200;

/** Options of {@link bridgeLiveKitRoom}. */
export interface BridgeRoomOptions {
  /** A room the caller already connected, with `autoSubscribe` on. The agent leaves it at the end. */
  readonly room: Room;
  /** A voice that is already connected, and that ends turns itself (`turnDetection: "server"`). */
  readonly voice: RealtimeVoice;
  /** The identity to listen to. Omitted ⇒ the first person with a microphone. */
  readonly participant?: string;
  readonly onError?: (error: Error) => void;
}

const monoAt = (sampleRate: number) =>
  new TransformStream<AudioFrame, Int16Array>({
    transform(frame, controller) {
      if (frame.sampleRate !== sampleRate || frame.channels !== 1) {
        throw new Error(`unexpected audio: ${frame.channels} channels at ${frame.sampleRate} Hz`);
      }
      controller.enqueue(frame.data);
    },
  });

async function publishSpeaker(room: Room, sampleRate: number): Promise<RoomSpeaker> {
  const source = new AudioSource(sampleRate, 1, SPEAKER_QUEUE_MS);
  const track = LocalAudioTrack.createAudioTrack("agent", source);
  const options = new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE });
  await room.localParticipant?.publishTrack(track, options);
  return {
    play: (samples) => source.captureFrame(new AudioFrame(samples, sampleRate, 1, samples.length)),
    queuedMs: () => source.queuedDuration,
    clear: () => source.clearQueue(),
    close: () => track.close(),
  };
}

function bridgeRoom(room: Room): BridgeRoom {
  return {
    onMicrophone(listener) {
      const report = (track: RemoteTrack, identity: string): void => {
        if (track.kind !== TrackKind.KIND_AUDIO) return;
        listener({
          identity,
          open: (sampleRate) =>
            new AudioStream(track, { sampleRate, numChannels: 1 }).pipeThrough(monoAt(sampleRate)),
        });
      };
      const onTrack = (track: RemoteTrack, _publication: unknown, who: { identity: string }) =>
        report(track, who.identity);
      room.on(RoomEvent.TrackSubscribed, onTrack);
      for (const participant of room.remoteParticipants.values()) {
        for (const publication of participant.trackPublications.values()) {
          if (publication.track) report(publication.track as RemoteTrack, participant.identity);
        }
      }
      return () => room.off(RoomEvent.TrackSubscribed, onTrack);
    },
    onLeave(listener) {
      const onParticipant = (who: { identity: string }) => listener(who.identity);
      const onEnd = () => listener(undefined);
      room.on(RoomEvent.ParticipantDisconnected, onParticipant);
      room.on(RoomEvent.Disconnected, onEnd);
      return () => {
        room.off(RoomEvent.ParticipantDisconnected, onParticipant);
        room.off(RoomEvent.Disconnected, onEnd);
      };
    },
    speaker: (sampleRate) => publishSpeaker(room, sampleRate),
    leave: () => room.disconnect(),
  };
}

/**
 * Puts a connected voice in a room the caller connected. {@link createLiveKitWorker} does both
 * from a room name; use this inside a worker of your own, such as one of LiveKit Agents.
 */
export function bridgeLiveKitRoom(options: BridgeRoomOptions): Promise<LiveKitAgent> {
  return bridge({ ...options, room: bridgeRoom(options.room) });
}
