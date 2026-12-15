/** The audio between a LiveKit room and a realtime voice, free of LiveKit's native library. */

import type { RealtimeVoice, RealtimeVoiceEvent } from "loopzero-sdk-tools/voice";

/** Why an agent left its room. */
export type LiveKitAgentEnd =
  /** `close()` was called. */
  | "closed"
  /** The person the agent was listening to left. */
  | "participant_left"
  /** The room ended, or the connection to it was lost. */
  | "room_ended"
  /** The voice's connection ended. */
  | "voice_ended"
  /** Audio could not be read from the room or played into it; `onError` got the cause. */
  | "failed";

/** An agent in a room. */
export interface LiveKitAgent {
  /** Resolves once the agent has left, with the reason. Never rejects. */
  readonly ended: Promise<LiveKitAgentEnd>;
  /** Closes the voice and leaves the room. */
  close(): Promise<void>;
}

/** A failure of the bridge itself. What the voice reports comes as it is. */
export class LiveKitAgentError extends Error {
  override readonly name = "LiveKitAgentError";
  constructor(
    readonly code: "listen_failed" | "playback_failed" | "leave_failed" | "worker_closed",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** One person's microphone. */
export interface RoomMicrophone {
  readonly identity: string;
  /** The audio as mono 16-bit samples at `sampleRate`, until the track ends. */
  open(sampleRate: number): ReadableStream<Int16Array>;
}

/** The agent's own audio track. */
export interface RoomSpeaker {
  /** Queues samples and resolves once there is room for more. */
  play(samples: Int16Array): Promise<void>;
  /** Audio queued and not played yet, in ms. */
  queuedMs(): number;
  /** Drops what is queued. */
  clear(): void;
  close(): Promise<void>;
}

/** What the bridge needs of a room. `room.ts` makes one from LiveKit's `Room`. */
export interface BridgeRoom {
  /** Reports each microphone, those already there first, until the returned function is called. */
  onMicrophone(listener: (microphone: RoomMicrophone) => void): () => void;
  /** Reports who left, or `undefined` when the room itself ended. */
  onLeave(listener: (identity: string | undefined) => void): () => void;
  speaker(sampleRate: number): Promise<RoomSpeaker>;
  leave(): Promise<void>;
}

/** Options of {@link bridge}. */
export interface BridgeOptions {
  readonly room: BridgeRoom;
  readonly voice: RealtimeVoice;
  /** The identity to listen to. Omitted ⇒ the first person with a microphone. */
  readonly participant?: string;
  readonly onError?: (error: Error) => void;
}

/** How much audio is handed to the speaker at a time. */
const SLICE_MS = 20;

/** The voice's audio on its way to the speaker, and how much of the answer was heard. */
class Playback {
  private readonly slice: number;
  private pending: Int16Array[] = [];
  private itemId: string | undefined;
  private playedSamples = 0;
  private pumping = false;

  constructor(
    private readonly speaker: RoomSpeaker,
    private readonly sampleRate: number,
    private readonly onError: (error: unknown) => void,
  ) {
    this.slice = Math.round((sampleRate * SLICE_MS) / 1000);
  }

  push(audio: Uint8Array, itemId: string): void {
    if (itemId !== this.itemId) {
      this.itemId = itemId;
      this.playedSamples = 0;
    }
    const samples = new Int16Array(audio.slice().buffer, 0, audio.byteLength >> 1);
    for (let at = 0; at < samples.length; at += this.slice) {
      this.pending.push(samples.subarray(at, at + this.slice));
    }
    if (!this.pumping) void this.pump();
  }

  /** Stops the answer; returns how much of it was heard, or `undefined` when none was playing. */
  cut(): number | undefined {
    const queued = this.speaker.queuedMs();
    if (this.pending.length === 0 && queued === 0) return undefined;
    this.pending = [];
    this.speaker.clear();
    return Math.max(0, (this.playedSamples / this.sampleRate) * 1000 - queued);
  }

  private async pump(): Promise<void> {
    this.pumping = true;
    try {
      for (let next = this.pending.shift(); next !== undefined; next = this.pending.shift()) {
        this.playedSamples += next.length;
        await this.speaker.play(next);
      }
    } catch (error) {
      this.pending = [];
      this.onError(error);
    } finally {
      this.pumping = false;
    }
  }
}

/** One microphone into the voice, until it ends or `stop` is called. */
function listenTo(
  microphone: RoomMicrophone,
  voice: RealtimeVoice,
  onError: (error: unknown) => void,
): { stop(): void } {
  const reader = microphone.open(voice.sampleRate).getReader();
  let stopped = false;
  const read = async (): Promise<void> => {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      if (stopped) return;
      const { buffer, byteOffset, byteLength } = next.value;
      voice.send(new Uint8Array(buffer, byteOffset, byteLength));
    }
  };
  read().catch((error: unknown) => {
    if (stopped) return;
    // Nothing is left to cancel in a stream that failed.
    stopped = true;
    onError(error);
  });
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      reader.cancel().catch(onError);
    },
  };
}

/**
 * Joins a connected voice and a connected room: the person's audio goes to the voice, and the
 * voice's answer to the agent's track. Speech over the answer drops what was not played yet and
 * tells the voice how much was heard.
 */
export async function bridge(options: BridgeOptions): Promise<LiveKitAgent> {
  const { room, voice } = options;
  const speaker = await room.speaker(voice.sampleRate);
  let settle: (reason: LiveKitAgentEnd) => void = () => undefined;
  const ended = new Promise<LiveKitAgentEnd>((resolve) => {
    settle = resolve;
  });
  let listening: { readonly identity: string; stop(): void } | undefined;
  let leaving: Promise<void> | undefined;

  const report = (code: LiveKitAgentError["code"], what: string) => (cause: unknown) =>
    options.onError?.(new LiveKitAgentError(code, what, { cause }));

  const end = (reason: LiveKitAgentEnd): Promise<void> => {
    leaving ??= (async () => {
      for (const off of listeners) off();
      listening?.stop();
      const steps = await Promise.allSettled([voice.close(), speaker.close(), room.leave()]);
      for (const step of steps) {
        if (step.status === "rejected") {
          report("leave_failed", "the agent could not leave cleanly")(step.reason);
        }
      }
      settle(reason);
    })();
    return leaving;
  };
  const fail = (code: LiveKitAgentError["code"], what: string) => (cause: unknown) => {
    report(code, what)(cause);
    void end("failed");
  };

  const playback = new Playback(
    speaker,
    voice.sampleRate,
    fail("playback_failed", "the answer could not be played into the room"),
  );
  const onSpeech = (): void => {
    const playedMs = playback.cut();
    if (playedMs !== undefined) voice.interrupt({ playedMs });
  };
  const onVoice = (event: RealtimeVoiceEvent): void => {
    if (event.type === "audio") playback.push(event.audio, event.itemId);
    if (event.type === "error") options.onError?.(event.error);
    if (event.type === "closed") void end("voice_ended");
    if (event.type === "speech_started") onSpeech();
  };
  const onMicrophone = (microphone: RoomMicrophone): void => {
    const { identity } = microphone;
    const wanted = options.participant ?? listening?.identity ?? identity;
    if (identity !== wanted) return;
    // The same person again is a microphone that was published anew: it replaces the old track.
    listening?.stop();
    const stream = listenTo(
      microphone,
      voice,
      fail("listen_failed", `the audio of ${identity} could not be read`),
    );
    listening = { identity, stop: stream.stop };
  };
  const onLeave = (identity: string | undefined): void => {
    if (identity === undefined) void end("room_ended");
    else if (identity === (options.participant ?? listening?.identity))
      void end("participant_left");
  };
  const listeners = [voice.on(onVoice), room.onLeave(onLeave), room.onMicrophone(onMicrophone)];

  return { ended, close: () => end("closed") };
}
