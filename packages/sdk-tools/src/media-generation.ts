/**
 * `loopzero-sdk-tools/media-generation`: the `video_generate` and `music_generate` tools and their
 * provider backends (OC-64).
 *
 * Its own entry rather than the barrel: `dist/index.js` has a gzip budget, and an app that only
 * runs file tools should not load HTTP clients it never calls.
 */

export {
  createElevenLabsMusicGenerator,
  type ElevenLabsMusicOptions,
} from "./elevenlabs-music.js";
export {
  createFalMusicGenerator,
  createFalVideoGenerator,
  DEFAULT_FAL_MUSIC_MODEL,
  DEFAULT_FAL_VIDEO_MODEL,
  FAL_QUEUE_BASE_URL,
  type FalMusicOptions,
  type FalVideoOptions,
} from "./fal-queue.js";
export type { MediaToolOptions, SavedMedia } from "./internal/media-generate-tool.js";
export {
  type MediaCallOptions,
  type MediaEndpointOptions,
  type MediaFetch,
  MediaGenerationFailure,
  type MediaGenerationFailureCode,
  type MediaGenerationFailureDetail,
  type MediaGenerationOperation,
} from "./internal/media-job-http.js";
export {
  type CreateMusicGenerateToolOptions,
  createMusicGenerateTool,
  DEFAULT_MAX_GENERATED_MUSIC_BYTES,
  DEFAULT_MAX_MUSIC_PROMPT_CHARS,
  type GeneratedMusic,
  type MusicGenerationRequest,
  type MusicGenerator,
} from "./music-generate.js";
export {
  createOpenRouterMusicGenerator,
  DEFAULT_MAX_MUSIC_BYTES,
  DEFAULT_MUSIC_TIMEOUT_MS,
  type OpenRouterMusicOptions,
  type OpenRouterMusicRequestBody,
} from "./openrouter-music.js";
export {
  createOpenRouterVideoGenerator,
  DEFAULT_MAX_VIDEO_BYTES,
  DEFAULT_VIDEO_TIMEOUT_MS,
  OPENROUTER_MEDIA_BASE_URL,
  type OpenRouterVideoOptions,
  type OpenRouterVideoRequestBody,
} from "./openrouter-video.js";
export {
  type CreateVideoGenerateToolOptions,
  createVideoGenerateTool,
  DEFAULT_MAX_GENERATED_VIDEO_BYTES,
  DEFAULT_MAX_VIDEO_PROMPT_CHARS,
  type GeneratedVideo,
  type VideoGenerationRequest,
  type VideoGenerator,
} from "./video-generate.js";
