import type { RealtimeVoice, RealtimeVoiceEvent } from "loopzero-sdk-tools/voice";
import { vi } from "vitest";

/** A voice driven by the test. `emit` is what the model would report. */
export function fakeVoice() {
  const listeners = new Set<(event: RealtimeVoiceEvent) => void>();
  const emit = (event: RealtimeVoiceEvent): void => {
    for (const listener of listeners) listener(event);
  };
  const voice = {
    sampleRate: 24_000,
    connect: vi.fn(async () => undefined),
    send: vi.fn<RealtimeVoice["send"]>(),
    answer: vi.fn<RealtimeVoice["answer"]>(),
    interrupt: vi.fn<RealtimeVoice["interrupt"]>(),
    on: (listener: (event: RealtimeVoiceEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: vi.fn(async () => undefined),
  } satisfies RealtimeVoice;
  return { voice, emit };
}
