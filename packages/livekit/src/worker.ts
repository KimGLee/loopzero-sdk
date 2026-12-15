/** A worker that sends an agent into a LiveKit room by its name. */

import { Room } from "@livekit/rtc-node";
import { AccessToken } from "livekit-server-sdk";
import type { RealtimeVoice } from "loopzero-sdk-tools/voice";

import { type LiveKitAgent, LiveKitAgentError } from "./bridge.js";
import { bridgeLiveKitRoom } from "./room.js";

/** Options of {@link createLiveKitWorker}. */
export interface LiveKitWorkerOptions {
  /** The server, such as `wss://my-project.livekit.cloud`. */
  readonly url: string;
  readonly apiKey: string;
  readonly apiSecret: string;
  /** A new voice for each room, not connected yet. */
  readonly voiceFor: (roomName: string) => RealtimeVoice;
  /** The agent's identity in the room. Omitted ⇒ `agent`. */
  readonly identity?: string;
  /** Told of what fails while an agent is in a room. */
  readonly onError?: (error: Error, roomName: string) => void;
}

/** Options of one {@link LiveKitWorker.join}. */
export interface JoinOptions {
  /** The identity to listen to. Omitted ⇒ the first person with a microphone. */
  readonly participant?: string;
}

/** Agents in rooms, one per room. */
export interface LiveKitWorker {
  /**
   * Sends an agent into a room, or returns the one already there. Rejects when the voice or the
   * room cannot be connected, and leaves nothing open then.
   */
  join(roomName: string, options?: JoinOptions): Promise<LiveKitAgent>;
  /** The rooms an agent is in, or is joining. */
  rooms(): string[];
  /** Takes every agent out of its room and refuses new ones. */
  close(): Promise<void>;
}

/** Enough to join; the connection outlives the token that opened it. */
const TOKEN_TTL_SECONDS = 600;

export function createLiveKitWorker(options: LiveKitWorkerOptions): LiveKitWorker {
  const identity = options.identity ?? "agent";
  const agents = new Map<string, Promise<LiveKitAgent>>();
  let closed = false;

  async function tokenFor(roomName: string): Promise<string> {
    const token = new AccessToken(options.apiKey, options.apiSecret, {
      identity,
      ttl: TOKEN_TTL_SECONDS,
    });
    token.kind = "agent";
    token.addGrant({ roomJoin: true, room: roomName, canPublish: true, canSubscribe: true });
    return token.toJwt();
  }

  async function enter(roomName: string, join: JoinOptions): Promise<LiveKitAgent> {
    const voice = options.voiceFor(roomName);
    const room = new Room();
    try {
      await voice.connect();
      await room.connect(options.url, await tokenFor(roomName), {
        autoSubscribe: true,
        dynacast: false,
      });
      return await bridgeLiveKitRoom({
        ...join,
        room,
        voice,
        onError: (error) => options.onError?.(error, roomName),
      });
    } catch (error) {
      await Promise.allSettled([voice.close(), room.disconnect()]);
      throw error;
    }
  }

  return {
    join(roomName, join = {}) {
      if (closed) {
        return Promise.reject(new LiveKitAgentError("worker_closed", "the worker was closed"));
      }
      const present = agents.get(roomName);
      if (present !== undefined) return present;
      const entering = enter(roomName, join);
      agents.set(roomName, entering);
      const forget = (): void => {
        agents.delete(roomName);
      };
      entering.then((agent) => agent.ended).then(forget, forget);
      return entering;
    },
    rooms: () => [...agents.keys()],
    async close() {
      closed = true;
      const present = await Promise.allSettled(agents.values());
      await Promise.all(
        present.flatMap((agent) => (agent.status === "fulfilled" ? [agent.value.close()] : [])),
      );
    },
  };
}
