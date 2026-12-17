/**
 * A music provider for `music_generate` and for any app that wants a track: ElevenLabs' music
 * model, `POST /v1/music` (https://elevenlabs.io/docs/api-reference/music/compose, read
 * 2026-12-17).
 *
 * One request makes the track, and the answer is the audio file itself, so the whole generation
 * runs under `timeoutMs`. The key travels in ElevenLabs' `xi-api-key` header. `instrumental`
 * becomes `force_instrumental` and `durationSeconds` becomes `music_length_ms`, which the API takes
 * between 3 and 600 seconds. The API has no field for lyrics, so they are written into the prompt.
 */

import {
  type MediaCallOptions,
  type MediaEndpointOptions,
  MediaGenerationFailure,
  readMediaBody,
  sniffAudio,
} from "./internal/media-job-http.js";
import type { GeneratedMusic, MusicGenerationRequest, MusicGenerator } from "./music-generate.js";
import { postMusicRequest, resolveMusicProvider, validMusicLyrics } from "./openrouter-music.js";

/** The model the API uses when the request names none (the reference above). */
const DEFAULT_ELEVENLABS_MUSIC_MODEL = "music_v1";

/** The length the API accepts, in milliseconds. */
const MIN_MUSIC_LENGTH_MS = 3_000;
const MAX_MUSIC_LENGTH_MS = 600_000;

/** Options for {@link createElevenLabsMusicGenerator}. */
export interface ElevenLabsMusicOptions extends Omit<MediaEndpointOptions, "pollIntervalMs"> {
  /** Music model, such as `music_v2_5`. Omitted ⇒ `music_v1`, the API's own default. */
  modelId?: string;
  /** API root, for a regional endpoint. Omitted ⇒ `https://api.elevenlabs.io/v1`. */
  baseUrl?: string;
  /** Largest track read back. Omitted ⇒ 32 MiB. */
  maxAudioBytes?: number;
}

/** The JSON body for one track; what the API cannot honour is refused before any call. */
function musicRequestBody(model: string, request: MusicGenerationRequest) {
  const lyrics = validMusicLyrics(request);
  if ((request.format ?? "mp3") !== "mp3") {
    throw new MediaGenerationFailure("music", "invalid_request", {
      reason: "unsupported_format",
      format: String(request.format),
    });
  }
  const lengthMs =
    request.durationSeconds === undefined ? undefined : Math.round(request.durationSeconds * 1000);
  if (
    lengthMs !== undefined &&
    (lengthMs < MIN_MUSIC_LENGTH_MS || lengthMs > MAX_MUSIC_LENGTH_MS)
  ) {
    throw new MediaGenerationFailure("music", "invalid_request", {
      reason: "duration_out_of_range",
      duration_seconds: request.durationSeconds ?? null,
      min_seconds: MIN_MUSIC_LENGTH_MS / 1000,
      max_seconds: MAX_MUSIC_LENGTH_MS / 1000,
    });
  }
  const prompt = request.prompt.trim();
  return {
    prompt: lyrics === "" ? prompt : `${prompt}\n\nSing these lyrics:\n${lyrics}`,
    ...(lengthMs === undefined ? {} : { music_length_ms: lengthMs }),
    ...(request.instrumental === true ? { force_instrumental: true } : {}),
    model_id: model,
  };
}

/**
 * Build a music generator over ElevenLabs. Only mp3 is produced.
 *
 * Throws at build time on a missing key, a base URL that is not http(s), a model id with
 * whitespace, or a limit that is not a positive integer. Each call rejects with a
 * {@link MediaGenerationFailure} (`operation: "music"`): `invalid_request` before any call for
 * lyrics with `instrumental`, a length outside 3 to 600 seconds or a format other than mp3; an HTTP
 * error; `unsupported_media_type`, `empty_media`, `too_large`, `timeout` or `aborted`.
 */
export function createElevenLabsMusicGenerator(opts: ElevenLabsMusicOptions): MusicGenerator {
  const { endpoint, model, maxAudioBytes } = resolveMusicProvider(
    "createElevenLabsMusicGenerator",
    opts,
    {
      baseUrl: opts.baseUrl ?? "https://api.elevenlabs.io/v1",
      authScheme: { header: "xi-api-key" },
    },
    opts.modelId ?? DEFAULT_ELEVENLABS_MUSIC_MODEL,
  );

  return async (request, options: MediaCallOptions = {}): Promise<GeneratedMusic> =>
    postMusicRequest(
      endpoint,
      options,
      { path: "/music", json: musicRequestBody(model, request), accept: "audio/*" },
      async (response) => {
        const track = await readMediaBody("music", response, maxAudioBytes, "audio/", sniffAudio);
        return { audio: track.bytes, mimeType: track.mimeType, model };
      },
    );
}
