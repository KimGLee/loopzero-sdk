# Changelog

## 0.7.0

### Minor Changes

- [`d67a346`](https://github.com/getloopscale/loopzero-sdk/commit/d67a346d4ee40d926b710fd2b34e74c54386ef1c) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - New `loopzero-sdk-tools/media` entry with two ffmpeg-based building blocks for finished video.
  
  `assembleDelivery` muxes a delivery MP4: the H.264 picture copied as it is, any number of audio tracks encoded to AAC 256 kb/s at 48 kHz stereo with exactly one marked default, optional mov_text subtitles that stay off until the viewer turns them on, chapters, a title and a comment. Each track carries the ISO 639-2 language and the name the caller gives it. The file is built in a temporary folder beside the output and only renamed into place once `probeDelivery` finds nothing wrong, so a failed run leaves no partial file. Failures throw `MediaDeliveryError` with a stable `code` and either the end of ffmpeg's stderr or the list of problems. `probeDelivery` returns that list on its own for any file, and `disableSubtitleTrack` clears the enabled flag that FFmpeg 6.1 leaves set on the subtitle track.
  
  `mixNarration` mixes narration takes over a music bed into a stereo 48 kHz float WAV, with an optional voice stem. ffmpeg only decodes the inputs; the processing runs in TypeScript and gives byte-identical output for the same input. Each take goes through a high-pass filter, a four-band EQ, a de-esser and a leveler at fixed settings, then lands at its start time. The music is ducked under the voice with an optional level curve, a short seeded room is added to the voice (2.4% of the voice convolved with the unscaled noise burst, about 14 dB under the dry voice), and a look-ahead limiter holds the sum under -1.8 dBFS. Overlapping takes and takes that run past the end throw `NarrationMixError`.

## 0.6.0

### Minor Changes

- [`4d42589`](https://github.com/getloopscale/loopzero-sdk/commit/4d42589abdaece7e2c96daeba1417bd60d333dba) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - `loopzero-sdk-tools/voice` gets speech with the time of each word, and a cache so the same line is paid for once.
  
  - `createElevenLabsTimedSpeechSynthesizer` calls ElevenLabs' `with-timestamps` endpoint and returns the audio with `words` (`word`, `startSeconds`, `endSeconds`) and `durationSeconds`. An answer without an alignment rejects with `VoiceProviderFailure` code `invalid_response`, reason `no_alignment`. `wordsFromCharacterAlignment` does the same conversion on an alignment you already have.
  - `createCachedSpeech` speaks a batch of lines through a `SpeechCacheStore`. It reserves the price of the lines the cache lacks in one `spend.reserve` call, speaks nothing when that returns `null` (`status: "over_cap"`), gives the reservation back when the first line fails and keeps it once a line was paid for.
  - `createMemorySpeechCache` and `createFileSpeechCache` are the two stores. The file store writes each file under a temporary name and renames it. `speechCacheKey` hashes the parts a cached clip depends on.
  
  `loopzero-sdk-tools/media-generation` gets `createElevenLabsMusicGenerator`, a `MusicGenerator` over ElevenLabs' `/v1/music`. `instrumental` becomes `force_instrumental` and `durationSeconds` becomes `music_length_ms`. A length outside 3 to 600 seconds, lyrics with `instrumental`, or a format other than mp3 is refused before any call.

## 0.5.0

### Minor Changes

- [`5170eda`](https://github.com/getloopscale/loopzero-sdk/commit/5170eda91f46c7da1b6d9e589a63ad38bbd315bb) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The oldest supported Node is 22.19. It was 22.12, and libraries these packages work with, `@vercel/sandbox` 5 among them, no longer load there.

- [`36795b1`](https://github.com/getloopscale/loopzero-sdk/commit/36795b111c50653f386e7918ebe43857106d345d) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - A realtime voice and three speech providers in `loopzero-sdk-tools/voice` ([#50](https://github.com/getloopscale/loopzero-sdk/issues/50)). `createOpenAiRealtimeVoice` holds a spoken conversation with one of OpenAI's realtime models over a WebSocket and runs the same tools an agent has when the model calls them. `createElevenLabsSpeechSynthesizer`, `createAzureSpeechSynthesizer` and `createGoogleSpeechSynthesizer` plug into `createTextToSpeechTool` like the OpenAI-compatible one. `VoiceProviderFailure.operation` can now be `"realtime"`.

## 0.4.0

### Minor Changes

- [`f7b3a8e`](https://github.com/getloopscale/loopzero-sdk/commit/f7b3a8e2982c3be3c9da30fbc442bb6c80f5153c) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - A sandbox backend can report its life: `sandboxId`, and optional `start`, `restart` and `reset` that resolve `{ outcome: "created" | "connected", sandboxId }`. `E2BSandbox.connect({ e2b, apiKey, sandboxId, reattach })` creates or reattaches an e2b sandbox through the `Sandbox` class you pass in; with `reattach: "required"` a missing sandbox throws `SandboxReattachError` instead of being replaced. `createRestartSandboxTool` in `loopzero-sdk-tools` restarts the sandbox and falls back to `reset` when the old one is gone ([#36](https://github.com/getloopscale/loopzero-sdk/issues/36)).

## 0.3.2

### Patch Changes

- [`a06d5af`](https://github.com/getloopscale/loopzero-sdk/commit/a06d5af29777c5a10cf7bd59e2c0ab02470d1a9f) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - A CommonJS project that checks library types (`skipLibCheck: false`) now compiles against these packages under `module: node16` ([#20](https://github.com/getloopscale/loopzero-sdk/issues/20)). The `.d.cts` entries imported the per-module `.d.ts` files, which TypeScript reads as ES modules because the packages are `"type": "module"`, so `import { Agent } from "loopzero-sdk"` in such a project failed with 95 TS1479 errors on 0.5.0 (0.4.5 already had 9 on `loopzero-sdk/workflow`). Every module a CommonJS entry reaches now has its own `.d.cts`. In `loopzero-acp/client`, the types of `@agentclientprotocol/sdk`, which publishes ES module types only, are imported with `resolution-mode: "import"`, which needs TypeScript 5.3 or later. ES module projects and exported types are unchanged.

## 0.3.1

### Patch Changes

- [`9be182c`](https://github.com/getloopscale/loopzero-sdk/commit/9be182ce029a3d66401918a5bc60e34d51c20c90) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The type declarations are now one `.d.ts` file per source module, written by TypeScript 7, in place of one bundled file per entry point. The exported names and their types are the same: a comparison of every entry point under `moduleResolution: node16`, before and after, found no export added or removed and no type changed. What a reader can notice is the layout under `dist/` (in `loopzero-sdk-tools` the per-module files sit under `dist/types/`) and the editor tooltip of 19 exports. The bundler had attached the comment at the top of their source file to the first declaration below it, so `EvictReason` described itself as the live agent cache and `AsyncSemaphore` carried an `@internal` tag. Each of the 19 now has its own description.

## 0.3.0

### Minor Changes

- [`6be7080`](https://github.com/getloopscale/loopzero-sdk/commit/6be7080200d17c95c041a57fad49a83bb14a9665) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Breaking: the computer-use tool and its X11 screenshot decoder moved from `loopzero-sdk-tools` to the new `loopzero-sdk-tools/computer` sub-path. The names keep their signatures; change the import.
  
  ```ts
  // before
  import { createComputerTool, xwdToPng } from "loopzero-sdk-tools";
  // after
  import { createComputerTool, xwdToPng } from "loopzero-sdk-tools/computer";
  ```
  
  Moved: `createComputerTool`, `CreateComputerToolOptions`, `readXwdHeader`, `XWD_LIMITS`, `XwdFormatError`, `XwdHeader`, `XwdNotWrittenError` and `xwdToPng`. The root entry was 40568 bytes gzipped against its 38000 byte budget and is now 37294. An app that runs file and shell tools no longer loads the desktop driver.

## 0.2.0

### Minor Changes

- [`09726aa`](https://github.com/getloopscale/loopzero-sdk/commit/09726aa6fc3733c074a728e4edb54cde85b62ee9) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Let `apply_patch`, `view_image`, `read_pdf` and `extract_document` run against an injected filesystem backend.
  
  - `loopzero-sdk/filesystem` gains optional backend operations: `deleteFile`, `rename` and `readFileBytes` (`FilesystemOptionalOperations`). Backends that implement only the four abstract methods still compile. `supportsFilesystemOperation` checks for one, and `requireFilesystemOperations` throws `FilesystemUnsupportedOperationError` (code `filesystem_unsupported_operation`) naming the first one missing. `LocalFilesystem` implements all three.
  - `createApplyPatchTool`, `createViewImageTool`, `createReadPdfTool` and `createExtractDocumentTool` take an optional `filesystem` provider, the same type the read, write and edit tools take. With it set, every read, write, delete and move goes through the backend and the local disk is not touched. Paths are still confined to `projectRoot` and checked for secret segments, and the size limits are checked against the backend's `stat` and against the bytes it returns. Without it, behaviour is unchanged.
  - `apply_patch` returns `read_only` for a read-only backend, with nothing written.
  - `loopzero-sdk-tools` now needs `loopzero-sdk` 0.2.0 or later.

- [`3407fd6`](https://github.com/getloopscale/loopzero-sdk/commit/3407fd638347e1d05cb59a7e023c4b4b55a6358a) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Add read-only GitHub and Hugging Face Hub tools.
  
  - `loopzero-sdk-tools/github` exports `createGithubReadTool` (`github_read`: a file or directory at a ref, or an issue or pull request with its comments and review comments), `createGithubSearchTool` (`github_search`: code, issues and pull requests, or repositories) and `createGithubTools`.
  - `loopzero-sdk-tools/huggingface` exports `createHuggingfaceSearchTool` (`huggingface_search`: models, datasets and Spaces), `createHuggingfaceReadTool` (`huggingface_read`: metadata, files and the README card), `createHuggingfacePapersTool` (`huggingface_papers`: daily list, search and one paper) and `createHuggingfaceTools`.
  - The token is optional, goes only to `api.github.com` or `huggingface.co`, and is never returned. Requests are built from validated input, redirects are followed only on the same origin, and every response and returned text is bounded. Failures are typed results; `rate_limited` names `reset_at` and `retry_after_seconds` when the service sends them.

- Add GitHub commit, Actions and checks tools, and file reads on the Hugging Face Hub.
  
  - `loopzero-sdk-tools/github` adds `createGithubCommitsTool` (`github_commits`: list history by ref, path, author and date, or read one commit with its changed files and optional diff hunks), `createGithubActionsTool` (`github_actions`: list workflow runs, list a run's jobs with their failed steps, read the end of a completed job's log with its `##[error]` lines) and `createGithubChecksTool` (`github_checks`: every check run and commit status of a pull request's head or of a ref, with one overall state). `createGithubTools` now returns all five GitHub tools.
  - Reading a job log needs a token, even on a public repository. The log is fetched from GitHub's signed storage URL without the token, and that URL never appears in a result or an error.
  - `huggingface_read` takes `path` to return one file of a model, dataset or Space as text. A file kept in LFS comes back as `lfs_pointer: true` with its size.

- Add `loopzero-sdk-tools/media-generation`, with `video_generate` and `music_generate` tools and their provider backends.
  
  - `createVideoGenerateTool` and `createMusicGenerateTool` save the clip or track under the project root (`videos/`, `music/`) with the confinement of `image_generate`, pass the run's cancellation signal to the provider, and call `onSaved` with the bytes so an app can attach the file to its reply. Defaults: 16 MiB per clip, 32 MiB per track.
  - `createOpenRouterVideoGenerator` runs a job on OpenRouter's `/videos` API: submit, poll until terminal, download, under one deadline. It reaches Veo, Seedance, Hailuo, Grok Imagine, Runway and Wan with one key.
  - `createOpenRouterMusicGenerator` streams a Google Lyria 3 track from OpenRouter's chat completions and decodes it as it arrives.
  - `createFalVideoGenerator` and `createFalMusicGenerator` use fal's queue API, and cancel the queued job when the call is aborted or times out.
  - Every backend rejects with a typed `MediaGenerationFailure` (`operation`, `code`, `detail`).

- Add Deepgram transcription and realtime transcription to `loopzero-sdk-tools/voice`. `createDeepgramTranscriber` posts a clip to Deepgram's pre-recorded `/v1/listen` with `nova-3` and `smart_format` by default, takes the key from `apiKey` or `DEEPGRAM_API_KEY`, and passes any other Deepgram parameter through `query`. `createDeepgramRealtimeTranscriber` opens Deepgram's streaming WebSocket with Node's own `WebSocket` and returns a session: send audio chunks with `sendAudio`, read `transcript` events (interim and final), `turn`, `speech_started`, `utterance_end` and `metadata` with `for await`, and call `finalize` or `close`. The session sends `KeepAlive` when no audio flows, reopens a dropped connection with backoff (not after a `1008` bad-audio close), holds audio sent meanwhile under a byte ceiling, and fails instead of buffering without limit. `transcribeAudioStream` wraps both ends for an async iterable of audio. Error bodies from every voice backend now have the key redacted before they are cut, and a Deepgram error gives its `err_code` as `provider_code`. New failure codes: `connect_failed`, `connection_closed` and `send_buffer_full`.

- Add `loopzero-sdk-tools/voice` with speech and transcription backends. `createOpenAiCompatibleSpeechSynthesizer` calls any OpenAI-compatible `/audio/speech` endpoint, OpenRouter's included, and its result can be passed straight to `createTextToSpeechTool` as `synthesize`. `createOpenAiCompatibleTranscriber` uploads a clip to `/audio/transcriptions`, and `createChatAudioTranscriber` sends it as an `input_audio` part to a chat model that takes audio, such as `google/gemini-2.5-flash-lite` on OpenRouter. The key and the base URL are always passed in, never read from the environment. Redirects are not followed, and every call has a deadline and a size ceiling. Failures reject with `VoiceProviderFailure`, which carries the operation, a code (`unauthorized`, `payment_required`, `rate_limited`, `invalid_request`, `unsupported_audio_type`, `empty_transcript`, `timeout` and others) and the provider's own message.

- Add `createWhisperCliTranscriber` to `loopzero-sdk-tools/voice`, a `Transcriber` that runs whisper.cpp's `whisper-cli` as a child process on the local machine, so a voice note is transcribed without a network call or a key. It takes the path of a ggml model, writes the clip to a temporary directory it removes afterwards, and converts any clip that is not WAV, MP3 or FLAC (an Ogg/Opus or AAC voice note) to 16 kHz mono WAV with `ffmpeg` first. Each call has a deadline (5 minutes by default) that kills the process. Failures reject with `VoiceProviderFailure`, which gains the codes `binary_not_found` and `process_failed`; the latter carries the exit code and the last 300 characters of stderr.

- `web_fetch` can now return the readable main content of a page instead of its raw body. Pass `contentExtractor: createReadableContentExtractor()` (from the new `loopzero-sdk-tools/web-fetch-readable` subpath) to `createWebFetchTool`, and the model gets an `extract_mode` input (`"raw"`, `"markdown"` or `"text"`) and a `max_chars` input. The extractor runs Mozilla Readability over a linkedom DOM and renders Markdown with turndown, and the result carries `title`, `byline`, `site_name`, `excerpt`, `published_time` and `lang`. Links and images keep absolute URLs, resolved against the URL after redirects. Content longer than `maxExtractedChars` (default 20 000) is cut and ends with an explicit truncation marker. Plain text, Markdown and JSON pass through unchanged. Other content types come back as `unsupported_content_type`, a page with no main content as `no_readable_content`, and a missing parser as `extractor_missing` with the install command. `@mozilla/readability`, `linkedom` and `turndown` are optional peers. Without a `contentExtractor`, `web_fetch` keeps its old schema, description and raw body. The SSRF, redirect and 1 MB guards apply in every mode.

- Add `loopzero-sdk-tools/xai-code-execution`, which exports `createXaiCodeExecutionTool`. The tool is named `code_execution`. It sends one analysis task to the xAI Responses API with the server-side `code_interpreter` tool, so the Python runs in xAI's sandbox and not on the host. It returns the answer, every interpreter run (code, logs, image URLs) and token and tool-call usage. The xAI API key must be passed in and is never read from the environment, because xAI bills each call. Failures come back as typed results that carry xAI's own error code and message: `unauthorized`, `rate_limited` with `retry_after_seconds`, `invalid_request`, `incomplete_response`, `timeout` and others. Redirects are never followed, so the key cannot leave `api.x.ai`.

### Patch Changes

- `createSearxngWebSearchAdapter` now rejects an answer that has no results and lists `unresponsive_engines`, with a message naming each engine and its reason (`searxng_search_failed: no results and unresponsive engines: google cse (timeout)`). Before, that answer resolved to `[]`, so `web_search` told the model the search ran and found nothing when the engines had timed out or been blocked. An HTTP 403 now says the instance may not enable the json format and that `json` goes in `search.formats` of its `settings.yml`, since that is the 403 a default SearXNG install returns.

## 0.35.0

### Minor Changes

- [#1585](https://github.com/getloopscale/loopzero-sdk/pull/1585) [`030d622`](https://github.com/getloopscale/loopzero-sdk/commit/030d6224b0c447958d4eec066910f746628020fc) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - Export `readImageFile` and `ReadImageResult`: the size-capped, single-descriptor image reader behind `view_image`, so a host that attaches images outside the tool no longer writes its own. It does no path confinement; apply your own policy to untrusted paths.

## 0.34.0

### Minor Changes

- [#1309](https://github.com/getloopscale/loopzero-sdk/pull/1309) [`4b3208d`](https://github.com/getloopscale/loopzero-sdk/commit/4b3208d1ffdb14ce6805fbf22136c11362bdbcd7) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - Add `createComputerTool` and `CreateComputerToolOptions`: an X11 computer-use tool (screenshot, mouse_move, left_click, type) through `xdotool`, with no shell, a minimal environment, validated text and coordinates, serialized pointer actions, and a bounded screenshot description.

- [#1322](https://github.com/getloopscale/loopzero-sdk/pull/1322) [`ba49e0e`](https://github.com/getloopscale/loopzero-sdk/commit/ba49e0e286723553342472496d61448b309d24e2) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - Add `resolveWebSearchAdapter(env)` to pick a Brave, SearXNG, Tavily or generic HTTP web search adapter from environment variables, with the credentials to mask ([#1046](https://github.com/getloopscale/loopzero-sdk/issues/1046)).

## 0.33.0

### Minor Changes

- [#1256](https://github.com/getloopscale/loopzero-sdk/pull/1256) [`42ce590`](https://github.com/getloopscale/loopzero-sdk/commit/42ce59006344bca2506452661be593ca370f3893) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - Add `xwdToPng` and `readXwdHeader` to decode an Xvfb framebuffer dump (X Window Dump) into a PNG with bounded allocation, plus `XwdFormatError`, `XwdNotWrittenError` and `XWD_LIMITS`.

## 0.32.0

### Minor Changes

- [#1163](https://github.com/getloopscale/loopzero-sdk/pull/1163) [`d477376`](https://github.com/getloopscale/loopzero-sdk/commit/d4773767e371b52a98135544fb6304f66dbb422c) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - `createWriteFileTool`, `createEditFileTool` and `createApplyPatchTool` accept `baseDir`: the base for relative paths, separate from the `projectRoot` boundary. A `baseDir` outside `projectRoot` throws `BaseDirOutsideProjectRootError` at construction.

### Patch Changes

- [#1172](https://github.com/getloopscale/loopzero-sdk/pull/1172) [`47f2b94`](https://github.com/getloopscale/loopzero-sdk/commit/47f2b94e8a8f3f4e26c19e85b83a680d09746e5c) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - `createTodolistTool()` and `createPlanModeTool()` now return types assignable to `CustomTool`, so they go straight into `AgentOptions.tools` without `as unknown as CustomTool`. Types only: `inputSchema` is `Record<string, unknown>` and `handler` takes `Record<string, unknown>`; runtime behavior and results are unchanged.

## 0.31.0

### Minor Changes

- [#978](https://github.com/getloopscale/loopzero-sdk/pull/978) [`ae77f76`](https://github.com/getloopscale/loopzero-sdk/commit/ae77f768fbec735249422569e9cbba739b199893) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - Image generation: `generateImage` (OpenAI-compatible `/images/generations` call) in `loopzero-sdk`, and the `image_generate` tool (`createImageGenerateTool`) in `loopzero-sdk-tools`, which writes the image into the workspace and returns its path for `view_image`.
  
  `generateImage` also takes `route: "chatgpt"` to use the ChatGPT-subscription login through the Responses API `image_generation` tool.

## 0.30.0

### Minor Changes

- [#880](https://github.com/getloopscale/loopzero-sdk/pull/880) [`66a88dc`](https://github.com/getloopscale/loopzero-sdk/commit/66a88dc67decaddf33e9d5eeb6b0fec4e5cb1605) Thanks [@aifactory-paulohenriquevn](https://github.com/apps/aifactory-paulohenriquevn)! - Add `createSecretsTool`, imported from the subpath `loopzero-sdk-tools/secrets`: lists secret names and hands a secret to another tool by reference (`{{secret:NAME}}`) without the value reaching the model.

## 0.29.0

### Minor Changes

- [#859](https://github.com/getloopscale/loopzero-sdk/pull/859) [`0b76797`](https://github.com/getloopscale/loopzero-sdk/commit/0b767975a8076a82c7834b5b11a032083fd06a51) Thanks [@getloopscale](https://github.com/getloopscale)! - `createGoalTool`, from the `loopzero-sdk-tools/goal` subpath, adds a `goal` tool that keeps one
  standing goal per session across turns, for an objective that outlives a single turn (a checklist
  stays with `todolist`). Its actions are `set`, `get`, `complete` and `clear`. `set` replaces an
  existing goal and returns the previous text; `complete` on a finished goal is refused. Goals are
  keyed by the run's `ctx.threadId`, so one tool object serves many sessions, and calls without a
  thread id share one default goal. The goal lives in memory only and does not survive a restart.
  Goal text is trimmed and capped at 2000 characters by default (`maxGoalChars`); every failure is a
  typed result (`missing_goal`, `goal_too_long`, `no_goal`, `already_done`, `invalid_action`), never
  a throw. It ships from its own subpath rather than the package root, so the root bundle stays
  within its gzip budget.

- [#859](https://github.com/getloopscale/loopzero-sdk/pull/859) [`9a4adbf`](https://github.com/getloopscale/loopzero-sdk/commit/9a4adbf4d751049d46ccd00dbfba1e3d02f7e0ab) Thanks [@getloopscale](https://github.com/getloopscale)! - `loopzero-sdk-tools/web-search-adapters` adds two providers for `createWebSearchTool`:
  `createTavilyWebSearchAdapter` (a bearer-key POST; the key comes from `{ apiKey }` or
  `TAVILY_API_KEY`) and `createSearxngWebSearchAdapter` (a keyless GET against your own instance;
  the base URL comes from `{ baseUrl }` or `SEARXNG_BASE_URL`, and the instance must have the json
  format enabled). Both reject on a non-OK status, so the tool reports `search_failed`, and return an
  empty list for a 200 body without results. They ship from their own subpath so the root bundle
  stays inside its size budget. The request and response shapes follow each provider's public
  documentation and were not exercised against a live service.

### Patch Changes

- [#859](https://github.com/getloopscale/loopzero-sdk/pull/859) [`9024a16`](https://github.com/getloopscale/loopzero-sdk/commit/9024a16627657411c8be0d5e367f665f3e07c9a6) Thanks [@getloopscale](https://github.com/getloopscale)! - Add `structured_output`, a built-in tool that returns the model's object only when it validates against the consumer's zod schema, imported from the subpath `loopzero-sdk-tools/structured-output` (`createStructuredOutputTool({ schema })`). A valid call returns `{ ok: true, output }` with the parsed value; an invalid or non-object call returns the typed `invalid_structured_output` result with up to `maxIssues` `{ path, message }` issues and the full `issue_count`, and never throws. A schema that is not an object, or a `maxIssues` that is not a positive integer, fails at construction. The tool does not end the agent turn: the host stops on `ok: true`.

## 0.28.0

### Minor Changes

- [#794](https://github.com/getloopscale/loopzero-sdk/pull/794) [`1c7ec5b`](https://github.com/getloopscale/loopzero-sdk/commit/1c7ec5ba2c717b3a8375e09d16614f084f5c68ef) Thanks [@getloopscale](https://github.com/getloopscale)! - Add `createGithubLinkPreviewTool`, imported from `loopzero-sdk-tools/github-link-preview`. It gives an
  agent a `github_link_preview` tool that turns a github.com repository, issue or pull request URL into
  `{ ok, kind, url, title, state, summary }`: `open`, `closed` or `merged` for issues and pull requests,
  `active` or `archived` for repositories. The tool never requests the model's URL. It validates owner,
  repository and number and calls one fixed `https://api.github.com` endpoint built from them, with
  redirects refused. Defaults: a 10-second timeout covering the body read, a 1 MiB body cap and a
  500-character summary; the timeout and summary length are options. The `token` option is optional,
  reaches only that request and never appears in a result. Every failure is a typed result
  (`unsupported_url`, `redirect_blocked`, `not_found`, `rate_limited` with `retry_after_seconds`,
  `upstream_error`, `timeout`, `fetch_failed`, `invalid_response`), never a throw. The tool ships from its
  own subpath because the root bundle has no room in its size budget.

- [#796](https://github.com/getloopscale/loopzero-sdk/pull/796) [`4264514`](https://github.com/getloopscale/loopzero-sdk/commit/4264514840471fcb836964b6dbbff9440fb0cbe5) Thanks [@getloopscale](https://github.com/getloopscale)! - Add `screenshot_logbook`, a built-in tool that keeps a captioned log of images already inside the project root, imported from the subpath `loopzero-sdk-tools/screenshot-logbook` (`createScreenshotLogbookTool`). Action `record` appends an entry (root-relative path, media type, size, caption, time) for a png, jpeg, gif or webp file; action `list` returns the latest entries and the total. The log is a JSON Lines file under the project root (`logbook/screenshots.jsonl` by default) that holds references, never image bytes, and is rewritten through a temp file and a rename. Recording the same image twice gives two entries. Captions default to at most 500 characters and a log to at most 1000 entries (`maxCaptionChars`, `maxEntries`). Records on one tool instance run one at a time; two processes or two instances writing one log are not serialised and can lose an entry. Paths outside the root or under a secret segment are refused, and every failure is a typed result (`invalid_input`, `path_traversal`, `caption_too_long`, `unsupported_image_type`, `image_not_found`, `empty_image`, `log_full`, `log_corrupt`, `write_failed`) that leaves the log unchanged.

- [#787](https://github.com/getloopscale/loopzero-sdk/pull/787) [`e681e9d`](https://github.com/getloopscale/loopzero-sdk/commit/e681e9d98a8ff56d9bd92cf49f117b867311896c) Thanks [@getloopscale](https://github.com/getloopscale)! - `createTextToSpeechTool` adds a `text_to_speech` tool. The speech provider is the consumer's: the
  factory takes a `synthesize(text)` callback that returns the encoded clip and its mime type, and
  the tool holds no key and opens no socket. The clip is written atomically to a file under the
  project root (`audio/` by default, created when absent), with the same path confinement and
  secret-segment refusal as `view_image` and `read_file`. The model receives the relative path, the
  mime type and the byte count, never the audio. Text over 4096 characters and clips over 10 MiB are
  refused by default (`maxTextChars`, `maxAudioBytes`), as are unlisted mime types and empty audio;
  every failure is a typed result and leaves no file behind.

### Patch Changes

- [#789](https://github.com/getloopscale/loopzero-sdk/pull/789) [`87c5e88`](https://github.com/getloopscale/loopzero-sdk/commit/87c5e8832e37ab0cbbc33a4615096d1f3ec2dc6d) Thanks [@getloopscale](https://github.com/getloopscale)! - Add `extract_document`, a built-in tool that returns the text of a `.docx` inside the project root, imported from the subpath `loopzero-sdk-tools/extract-document` (`createExtractDocumentTool`). Paths outside the root, absolute paths and secret paths are refused before any file is opened, and failures are typed results (`unsupported_document_type`, `not_found`, `not_a_document`, `document_too_large`, `document_unreadable`, `document_engine_missing`). Text is cut at `maxChars` with `truncated` set. The engine is the optional peer `mammoth` (`npm install mammoth`), loaded on first call; pass `extractText` to use another engine.

- [#793](https://github.com/getloopscale/loopzero-sdk/pull/793) [`8635229`](https://github.com/getloopscale/loopzero-sdk/commit/8635229e593b4eb6769d038934f918377b1c03e9) Thanks [@getloopscale](https://github.com/getloopscale)! - New `createReadPdfTool`, imported from the subpath `loopzero-sdk-tools/read-pdf`: a `read_pdf` built-in that gives an agent the text of a PDF inside the
  project root, with its page count and character count. It refuses traversal, absolute paths outside
  the root, secret paths and symlinks that escape the root before opening a file, and returns typed
  `not_found`, `not_a_pdf`, `pdf_too_large`, `pdf_unreadable` and `pdf_engine_missing` results
  instead of throwing. The text is cut at `maxChars` (default 100000) with `truncated` set; files over
  `maxBytes` (default 10 MB) are refused unread.
  
  Text extraction uses `unpdf`, a new optional peer loaded on the first call: install it with
  `npm install unpdf` to use the default engine. Without it the tool returns `pdf_engine_missing`
  with that command and the load error. Pass `extractText` to use another engine. `unpdf` 2.x
  declares Node >=24 in its `engines`; the tool's tests pass with it on Node 22.12.
  
  The tool ships from its own entry, not from the package root, so `loopzero-sdk-tools` itself does
  not grow: `import { createReadPdfTool } from "loopzero-sdk-tools/read-pdf"`.

## 0.27.6

### Patch Changes

- [#724](https://github.com/getloopscale/loopzero-sdk/pull/724) [`d58f5ef`](https://github.com/getloopscale/loopzero-sdk/commit/d58f5efbc911ffa429082688a53b36fad659e305) Thanks [@getloopscale](https://github.com/getloopscale)! - The optional `simple-git` peer range moves from `^3.0.0` to `^4.0.1`. Every 3.x release up to
  3.36.0 is covered by published advisories (GHSA-x6jw-m9v5-85vh, GHSA-g4wm-2vf7-vfgr,
  GHSA-858h-whjf-mvg5): Git configuration includes and abbreviated long options can lead to command
  execution. 4.0.1 is the first release that fixes all of them.
  
  No tool in this package imports `simple-git`. `createGitDiffTool` and `createGitStatusTool` run
  `git` as a child process, so their behaviour does not change. A project that still has
  `simple-git` 3.x installed gets an unmet-peer warning and nothing else.

## 0.27.5

### Patch Changes

- [#664](https://github.com/getloopscale/loopzero-sdk/pull/664) [`d18d0d8`](https://github.com/getloopscale/loopzero-sdk/commit/d18d0d8237ee26315b6693947bd2a476a1e004b0) Thanks [@getloopscale](https://github.com/getloopscale)! - A V4A patch opening with `*** Begin Patch ***` now gets an error that names the near miss.
  
  The message was `Invalid patch: missing '*** Begin Patch'`. That is true about the exact match and
  misleading about the text on screen: the symmetric form CONTAINS the string it says is missing, so a
  writer greps for an absent line while the defect is three characters at the end of a line already
  there.
  
  Measured on a live run: a model wrote the symmetric form by analogy with the `*** Add File: …`
  headers this format also uses, spent three attempts against the old message, and abandoned the step.
  The analogy is the reason the mistake is common — every other marker in V4A carries a trailing
  token, and this one does not.
  
  The variant is **not** accepted. V4A is parsed by other tools, and widening it here would make a
  patch this runtime writes unreadable elsewhere. The error teaches the exact spelling instead: it
  quotes the offending line back and says which part to drop.
  
  Detection is a near-miss test — a line that starts with the marker and is not equal to it — so it
  also covers `*** Begin Patch v2` and any other trailing suffix, not the one spelling that prompted
  it. A patch with no marker at all keeps the original message.

## 0.27.4

## 0.27.4-next.1

### Patch Changes

- Updated dependencies [667bd3d]
- Updated dependencies [edfa59c]
- Updated dependencies [4415f83]
- Updated dependencies [9181434]
- Updated dependencies [edfa59c]
- Updated dependencies [edfa59c]
- Updated dependencies [4be7411]
- Updated dependencies [24fb692]
- Updated dependencies [edfa59c]
- Updated dependencies [912e3b9]
- Updated dependencies [374dd5f]
- Updated dependencies [16a996f]
- Updated dependencies [667bd3d]
- Updated dependencies [63617cd]
- Updated dependencies [edfa59c]
- Updated dependencies [edfa59c]
- Updated dependencies [926cb81]
- Updated dependencies [7f91326]
- Updated dependencies [edfa59c]
- Updated dependencies [243bd2c]
- Updated dependencies [edfa59c]
- Updated dependencies [ba6549f]
- Updated dependencies [edfa59c]
- Updated dependencies [374dd5f]
- Updated dependencies [374dd5f]
- Updated dependencies [21be5cb]
- Updated dependencies [edfa59c]
- Updated dependencies [5d174f2]
- Updated dependencies [0c4df84]
- Updated dependencies [618cd02]
- Updated dependencies [edfa59c]
- Updated dependencies [d1182ae]
- Updated dependencies [31fea8f]
- Updated dependencies [691d8e6]
- Updated dependencies [1499923]
- Updated dependencies [0ceeddc]
- Updated dependencies [f64ab2b]
- Updated dependencies [558dd30]
- Updated dependencies [94722e8]
- Updated dependencies [6aeeadb]
- Updated dependencies [7f2bce4]
- Updated dependencies [edfa59c]
- Updated dependencies [266ffc8]
- Updated dependencies [e0a1ab9]
- Updated dependencies [edfa59c]
  - loopzero-sdk@5.0.0-next.1

## 0.27.4-next.0

### Patch Changes

- Updated dependencies [01630ec]
  - loopzero-sdk@4.63.4-next.0

## 0.27.3

### Patch Changes

- 09f3d05: Record that the vitest JSON-report contract `run_vitest` depends on was measured across majors 2, 3 and 4, rather than assumed.

  The peer range is unbounded (`vitest >=2.0.0`) and the tool shells out to `npx --no-install vitest run --reporter=json`, reading four fields off the report's top level without validation. Nothing imports vitest, so no compiler notices a renamed field — the docblock warned about that risk and nobody had checked it.

  Measured 2026-08-31: the same suite under 2.1.9, 3.2.7 and 4.1.11 emits `numTotalTests`, `numPassedTests`, `numFailedTests` and `success`, correctly, every time. Two majors above the declared floor are published and the promise holds.

  Documentation only — no behaviour changes. The docblock now states what was checked, and that the observation expires when vitest 5 ships.

## 0.27.2

### Patch Changes

- 1a4bbcf: The declared `loopzero-sdk` peer range stops promising a version the package does not compile against.

  It declared `>=4.19.3` and fails at exactly that floor, with `error TS2552: Cannot find name`. npm
  resolves the combination with no `ERESOLVE` and no peer warning, and the break surfaces in the build,
  far from the range that caused it.

  The real floor is `4.54.0`, measured by bisecting the 116 stable 4.x releases with a real build as the
  oracle: `4.53.1` fails and `4.54.0` passes. They are adjacent in the published list, so this is the
  exact version rather than an interval.

  This package had been excluded from the sibling finding (getloopscale/loopzero-sdk#423) for declaring a
  narrower range than the other four. A narrower range can still be false — it is just false over a
  smaller interval (getloopscale/loopzero-sdk#425).

## 0.27.1

### Patch Changes

- e3f2a82: Public-API documentation reviewed file by file, and corrected wherever it disagreed
  with the code. The docblocks ship in the `.d.ts`, so these read as behaviour changes
  in an editor even though no behaviour changed.

  The corrections that change what a caller would do:

  - **`sdk-cache` documented its own premise backwards.** The header example labelled a
    semantic hit as if it avoided the provider call. `asPlugin()` returns the cached
    answer as `recalledContext`, which the agent loop injects as a `<memory-context>`
    block _before_ the prompt — the request still goes to the provider. The two modes
    are now labelled separately, with a table saying which one short-circuits and which
    one seeds.
  - **`sdk-handoff`'s five error classes said "throw".** Under the plugin wiring the
    handler never throws; every failure becomes a tool result `{"ok":false,…}` handed
    back to the model. Each class now says where it is actually observable. The header
    also told readers to `import { Handoff } from "loopzero-sdk"`, from which it was
    extracted.
  - **`sdk-budget`'s `charge()` claimed idempotency across concurrent calls.** The mutex
    serialises, it does not deduplicate: two identical calls record twice. Related, and
    newly documented: with `maxUsd` set, a model missing from the pricing table denies
    every request rather than passing it — and the table matches by exact string, so
    `"openai/gpt-4o"` does not match `"gpt-4o"`.
  - **The three `memory-*` adapters advertised an env-var fallback they do not read**,
    and their peer dependencies are required rather than optional. Their behavioural
    differences are now stated where they break the "interchangeable adapter"
    assumption — honcho ignores `k` and always throws on `delete`; mem0 recalls across
    sessions by design; supermemory ignores `sessionId` entirely.
  - **`sdk-memory`'s `truncated` flag was documented as its own inverse**, and its
    dreaming sweep claimed a mutex it never takes against the writer it names.
  - **`sdk-tools`** corrected `run_vitest`'s unreachable `no_vitest` code, `truncation`'s
    replacement-character claim, and two return shapes missing a live error code.
  - **`acp`/`cli`** corrected sixteen statements including a named error class that is
    not the one raised, a handler documented as calling `fork()` that refuses
    unconditionally, handlers described as pure that mint ids and mutate a store, a
    config loader credited to Zod in a package that does not import it, and a `--force`
    scaffold described as atomic that deletes the destination before the rename.

  Undocumented public symbols were documented across every package, with each claim
  checked against the implementation rather than inferred from the name.

- e368fc1: Every published declaration file now compiles without `skipLibCheck` (#345). The
  DTS rollup emitted symbols as a re-export from a chunk while omitting them from
  that chunk's `import`, and dropped type-only imports from external packages —
  leaving 51 unresolved references across ten of the twelve packages. Nothing broke
  at runtime, and `tsc` stayed green for anyone with `skipLibCheck` on, but a
  consumer running type-aware lint saw every type reached through one degrade to
  `error`.

  The declarations are repaired at build time from the compiler's own diagnostics.
  No source or API change.

- 434b25f: `edit_file` wrote its backup to `<path>.bak` with `copyFile`, and the project-root guard that
  validates `path` never looked at that second path. An attacker who could place a file inside the
  workspace ahead of the edit — which is the ordinary situation for an agent working on a repository
  it did not write — could plant a symlink there and have the backup written through it, anywhere on
  the filesystem the process could reach.

  Reproduced before the fix: a symlink at `<path>.bak` pointing outside the project root received the
  file's contents, and `edit_file` reported success.

  The backup is now opened with `O_NOFOLLOW`, so the kernel refuses a symlink outright rather than a
  check deciding it is safe and the write happening a moment later. An existing **regular** `.bak` is
  still overwritten, so the documented behaviour is unchanged for every legitimate edit.

  When the path is refused, the tool returns `{ ok: false, error: "unsafe_backup_path" }` and **does
  not perform the edit**. An edit that silently proceeded without the backup the caller asked for
  would be the quieter bug.

- 9e1b0f7: `git_status` with an injected sandbox now asks the backend whether there is a repository, instead of
  probing the host.

  A session whose checkout lives inside the backend got `{ ok: false, error: "not_a_repo" }` for a
  repository that was perfectly present where the command would have run — while `git_diff`,
  configured identically in the same session, worked. `not_a_repo` exists so the model cannot read "no
  repository" as "nothing changed", so being wrong about it is worse than being unavailable.

  The path-scope check also moves ahead of the probe: a traversal attempt in a confined session used
  to be answered `not_a_repo` rather than `path_traversal`.

- aadc9dd: Seventeen more negative-case tests now identify which failure they caught, and a registry test suite
  stops sleeping to make timestamps differ.

  Most of those assertions turned out to be under-asserting rather than untestable: twelve of them sat
  on errors that were **already typed**, and simply checked that something threw. They now name the
  class, the stable code and a message fragment — which means a change that swaps one failure for
  another is caught, where before any error at all satisfied the test.

  Four remain matched on a message fragment because the underlying error genuinely has no type yet, and
  one of those is filed separately: a public entry point throwing a plain error gives callers nothing to
  branch on but a string that changes whenever someone improves the wording.

  Four more were reclassified out of scope after reading the source rather than the name: they raise
  errors owned by Node, by the schema library, or by a database driver, and pinning a third-party class
  buys little.

  Separately, the live-agent-registry tests slept thirteen times — some to force last-used timestamps
  apart so eviction ordering could be asserted, others to let fire-and-forget cleanup finish. Both are
  now driven by the test clock, a mechanism this same file already used elsewhere and which needed no
  production change. The file runs in a fraction of the time and no longer depends on how busy the
  machine is.

- 8226bc6: Fourteen negative-case tests now identify which guard fired, and a scheduled job keeps test-order
  independence honest.

  Assertions that only checked "something threw" now assert the error class, its stable code and a
  message substring — for concurrency validation, retry configuration, path traversal, filename
  validation and credential loading. Each conversion was verified by mutating the production error's
  code and watching the corresponding test fail, so the assertions are pinned to the real constants
  rather than to a copy of them.

  Forty-five remaining sites are deliberately left alone and grouped with reasons: ten raise validation
  errors owned by a third-party schema library, thirteen surface Node's own errors, and twenty-two are
  plain untyped errors in our code where there is no class or code to assert yet.

  Separately, the suite runs one file at a time, and a comment in the configuration said that was
  covering up a leak. Measured: with file-level parallelism restored the suite is fully green, twice
  over — the two leaks that comment named have since been fixed. Restoring _within-file_ concurrency
  plus randomised order does still fail, reproducibly, in one file that shares a mutable counter
  between its cases; that is filed on its own and is not fixed here.

  The default gate is unchanged. A separate weekly job runs the suite in shuffled order so the
  remaining coupling keeps surfacing instead of staying suppressed by the serial default.

  Also documented for contributors: what makes a wait trustworthy, and why a premise that justifies
  deleting something needs checking in a way that a premise justifying keeping something does not.

- e699569: **The repository moved to the official `getloopscale` organization.** Every `repository`, `bugs` and `homepage` field now points there, along with the README, `CONTRIBUTING.md`, `SECURITY.md` and the issue templates. Existing clones and any URL already published keep working — GitHub redirects a transferred repository permanently — so this is a correctness fix for the metadata npm renders, not a break.

  **The Apache-2.0 text every package ships was replaced with the official one.** The copy distributed until now had paragraph 4(d) truncated: it read "except as required for describing the origin of the Work and reproducing the content of the NOTICE file", dropping "reasonable and customary use" from the licensed clause. §4(d) governs what a redistributor must do with attribution notices, and the omission narrowed it.

  That matters more than a typo would. The manifests declare the SPDX identifier `Apache-2.0`, which is an assertion that the terms are _the_ Apache-2.0 terms — a licence scanner resolves the identifier and never reads the file. A consumer's compliance review, which does read the file, would find a body that no longer matches the identifier and has no name of its own. Every `LICENSE` in this repository is now byte-identical to the canonical text, with the appendix filled in.

  Nothing else about the terms changed: the licence is the same licence it has always been meant to be, and no package changes what it grants.

- f7311b0: When a tool's output exceeds its budget, the full untruncated output is written to an overflow
  file. That file's name was `overflow-<timestamp>-<8 hex characters>.txt`: eight characters is 32
  bits, and the rest of the name is a clock reading anyone can predict. The write itself followed
  symlinks, so a guessed name planted ahead of time would have received the content — and by
  construction that content is the largest thing the tool produced.

  The name now carries a full UUID, and the file is created exclusively (`O_CREAT|O_EXCL`), which
  POSIX requires to fail when the path already exists, symlinks included. There is no longer a window
  between deciding a path is safe and writing to it.

  No behaviour changes for any caller: the overflow path is still returned in the truncation trailer,
  and it is still unique per truncation.

- f692988: The reference docs no longer ship inside the package. `node_modules/loopzero-sdk/docs/` is gone, along with the `harness-capability-map.md` and `error-codes.md` files it carried — the `docs` entry was removed from the published `files` list and the build step that generated it was removed with it.

  The exported TypeScript types are now the only reference surface, and they remain the canonical contract: every public primitive carries its import path, signature and JSDoc example, surfaced by your editor. Nothing about the runtime API changed.

  The scaffolded agent context still ships, unchanged, under `claude-template/`.

- 131b497: `run_vitest` now reports `no_vitest` when vitest is not installed, as its contract always said.

  `npx --no-install` starts, complains on stderr and exits non-zero with nothing on stdout, so the
  case reached `unparseable_output` — which reads as "vitest ran and printed something I could not
  parse", sending a reader after a reporter or parser problem instead of a missing dependency.
  `no_vitest` was reachable only when the `npx` binary itself could not be spawned.

  The detection is text matching on npm's complaint, and npm's wording is not a contract: if it ever
  changes, the case falls back to the old `unparseable_output` with the real reason in the payload
  rather than to a wrong answer.

- 3ecc956: The barrel-export smoke test now asserts behaviour, not just that a name is a function.

  It was flagged as redundant with four build gates that supposedly enforce the same public surface.
  Measured, the four do not reach this package at all: two are filtered to a different package by name,
  one hardcodes a path under that package, and the fourth's configuration declares only two workspaces,
  neither of them this one. Proved by renaming an exported factory and running all four — every one
  stayed green, and only this test noticed.

  So deleting it would have removed the only coverage of that surface. It keeps its export checks and
  gains a case that invokes a factory and asserts the tool descriptor it returns — name, description,
  input schema and handler — which is the behavioural assertion no build gate can make.

- c7385d2: Test runs no longer claim every core on the host.

  None of the package configs capped `maxWorkers`, so vitest's default applied: `os.availableParallelism()`,
  one fork per core, each booting a full test environment. The repo's `test` script is
  `turbo run test --filter='./packages/*'`, so that default is paid once per package _concurrently_ —
  nproc forks times turbo's concurrency, on nproc cores. Measured on a 12-thread machine during an
  unrelated investigation, two vitest pools alone were enough to reach load average 33.89 with the
  desktop unusable; a full fan-out is several times that.

  `loopzero-sdk` is the interesting case. B-104 recorded on 2026-08-19 that the `poolOptions.forks.*`
  block was 100% dead in Vitest 4, deleted it, and noted that `fileParallelism: false` was forcing
  `maxWorkers` to 1 unconditionally, so a fork-count knob could not act. B-059 then flipped
  `fileParallelism` to `true` on 2026-08-20, which made the knob able to act again — and nothing
  reintroduced one, so the package silently went back to the uncapped default. That comment has been
  corrected along with the config; it claimed no knob existed, which is no longer true.

  The cap leaves 4 cores free (`Math.max(2, cpus().length - 4)`), scaling with the runner rather than
  hard-coding one machine's core count. It costs no wall-clock: measured in `loopzero-ui`, the full
  suite ran 73.96s at 4 workers against 74.36s at 12, so the parallelism above the cap was already
  noise. Verified as resolved config rather than as file contents — `createVitest` reports
  `maxWorkers: 8` on a 12-thread host, which is the formula, not the default.

  This changes no published behaviour; it is test tooling only. Refs getloopscale/loopzero-ui#51.

- e1fe586: `view_image` checked a file's size with one path lookup and read its bytes with another. Between
  the two, the path could resolve to something else — so the size cap, which is the only thing
  keeping an unbudgeted image out of an LLM's context, described a file that was not the one
  returned.

  It now opens the file once and both sizes and reads through that descriptor. A descriptor cannot
  be swapped, so the two operations describe the same file by construction rather than by a check
  that can be outrun.

  The descriptor is closed on every path, including the early return when the image is over the cap.

## 0.27.0

### Minor Changes

- c18c655: `createViewImageTool` reaches consumers.

  The tool was committed on 2026-08-14, three days after `0.26.3` went to the registry, and no version
  was cut — so the published `0.26.3` and the source at `0.26.3` were different packages. Anyone
  resolving the range got a build without the image tool, and `loopzero-agents` could not forward what
  its dependency did not ship.

  The measurable cost: LoopCode wrote `packages/agent/src/tools/view-image.ts` by hand — the only local
  tool in a ten-tool registry where the other nine are framework built-ins.

  Note for consumers migrating off a hand-rolled equivalent: this `toModelOutput` returns the image
  block ALONE on success, and leaves a failure as text so the model can read the reason and retry.
  An implementation that also emitted a leading text line will change what the model receives.

## 0.26.3

### Patch Changes

- 8790f70: Refuse a `workspace:` range before it can reach npm.

  Five of this repo's twelve publishable packages declare internal dependencies as `workspace:^`, which
  is correct on disk and becomes an unrecoverable defect if the publish goes out through a tool that
  does not rewrite it: `pnpm` resolves the protocol while packing, `npm` ships the manifest verbatim.
  A version published that way fails to install for everyone and cannot be corrected — only
  deprecated.

  Every publishable package now runs the guard in `prepublishOnly`, so it fires whichever way the
  publish is invoked, and `pnpm release` runs it once across the repo before `changeset publish`.

  Note for anyone reading a published manifest: the `prepublishOnly` entry points at a path inside
  this repository. It never runs for a consumer — the hook only fires when the package itself is
  published — and guarding the entry point that a hand-run `npm publish` actually uses was worth the
  cosmetic wart of shipping the line.

## 0.26.2

### Patch Changes

- a713fc7: `interactive_shell` no longer flattens a session-cap error into
  `interactive_unavailable`.

  `toErrorJson` matched `InteractiveUnavailableError` first, so `MaxSessionsError` — which extends it —
  took that branch and lost `max` and `liveSessionIds`. Those are the only actionable fields in the
  error: without them the model cannot tell a missing backend from a session cap it could clear by
  reusing one of the open sessions, which is exactly what `loopzero-sdk-pty`'s docblock says those
  fields exist for.

  The check is structural rather than `instanceof`, because the class lives in `loopzero-sdk-pty` and
  this package does not depend on it — and the tool takes an injected backend, so any provider
  reporting the same two fields gets the same treatment.

  Measured from a consumer that had forked this tool's entire schema and handler to recover the fields,
  since there is no error seam to override.

## 0.20.1

### Patch Changes

- apply_patch (V4A) M18 review fixes — a security-critical writing tool hardened after adversarial review:
  - **Security:** the forbidden-secret guard now blocks `.env`/`.git`/`node_modules`/`.loopscale` at ANY path
    depth (not just the first segment) and defeats absolute-path spelling (`<root>/.env`) — closing a hole
    where a nested `sub/.git/hooks/…` or an absolute secret path could be written.
  - **Contract:** every fs error (`EISDIR`/`ENOTDIR`/`EACCES`/…) maps to a typed `{ ok: false, error: 'io_error' }`
    instead of throwing out of the handler (the "always JSON" contract now holds).
  - **Atomicity:** a file touched by two hunks is rejected (`duplicate_target`) — no silent lost-update.
  - **Safety:** Add over an existing file is rejected (`file_exists`); Delete of a missing file is `not_found`.
  - **Matching:** `*** End of File` edits of the last line now apply (eof anchoring made a hint with a
    general-search fallback, fixing the phantom-trailing-newline case).

## 0.20.0

### Minor Changes

- 68d0e7f: `createApplyPatchTool` now parses Codex's **V4A patch grammar** (`*** Begin Patch` … `*** End Patch`;
  `*** Add/Update/Delete File:`, optional `*** Move to:`, `@@`-anchored `+`/`-`/context hunks) instead of a
  unified diff — the format the model actually emits in a Codex-style agent. **BREAKING:** the `{ patch }`
  input is now a V4A patch, not a unified diff. Matching uses a context-tolerant ladder (exact → rstrip →
  trim → unicode) mirroring Codex `seek_sequence`; `@@ <ctx>` anchors the search; `*** End of File` anchors
  to the tail. Applied **strictly atomically** — the whole patch is planned (every file read + new content
  computed + path security-checked) before any write, so a parse error / context mismatch / path violation
  anywhere yields a typed error and ZERO writes (stronger than Codex, which can leave partial writes).
  Add File strips one `+` and always ends with a trailing newline; Update+Move transforms the old content
  and renames. New `internal/v4a-patch.ts` parser/matcher.

## 0.19.0

### Minor Changes

- `createSearchTextTool` gains two ADDITIVE, opt-in options (both default OFF ⇒ existing literal, project-
  scoped behavior unchanged): `regex` — match `query` as a JavaScript RegExp (grep semantics; an invalid
  pattern returns `{ ok: false, error: 'invalid_regex' }` before walking), and `allowAbsolute` — honor an
  absolute `path` scope outside `projectRoot` (Codex read-only "reads-anywhere"; forbidden dirs still
  skipped). Together they let one built-in cover both literal content search and grep-style regex search.

## 0.18.0

### Minor Changes

- `createReadFileTool` gains three ADDITIVE, opt-in Codex-grade capabilities (all default OFF, so existing
  consumers are byte-identical): `lineNumbers` (render a `cat -n` `<n>\t<line>` view so the model can cite/
  edit by line), `offset`/`limit` input params (page through a large file), and `allowAbsolute` (honor an
  absolute path outside `projectRoot` — the Codex read-only "reads-anywhere" sandbox). Security: with
  `allowAbsolute`, the secret guard now blocks `.env`/`.git`/`node_modules`/`.loopscale` at ANY path depth (not
  just the project-relative first segment), closing an absolute-path exfiltration hole. Opt-in only.

## 0.17.0

### Minor Changes

- c98c40a: Add `createUpdatePlanTool` — a Codex-faithful `update_plan` built-in. The model posts a DECLARATIVE plan
  (an ordered list of steps, each `pending | in_progress | completed`) and refreshes it as work proceeds.
  Surface-agnostic by design: returns STRUCTURED `{ ok, explanation, steps, warning? }` so each surface
  renders the checklist itself (no hard-coded glyphs). Follows Codex's "exactly one step in_progress"
  invariant as a non-fatal `warning` (never rejects), so the agent self-corrects on the next update.
  Distinct from the imperative `createTodolistTool` (add/complete by id) and `createPlanModeTool` (mode
  toggle) — this is the declarative full-plan post.

## 0.16.0

### Minor Changes

- ef00db3: Add `createCurrentTimeTool` — a built-in `current_time` tool. Codex-faithful at the core (Codex's
  `clock.curr_time` returns UTC as `YYYY-MM-DD HH:MM:SS UTC`); this keeps that as the default and adds an
  optional IANA `timezone` (additive superset — omitted ⇒ UTC) plus an unambiguous `iso` instant. Returns
  `{ ok, current_time, iso, timezone }` or `{ ok: false, error: 'invalid_timezone' }`. The clock is
  injectable (`{ clock }`) so the tool is deterministic under test.

## 0.15.1

### Patch Changes

- 4c5bd35: M15 review fixes (injected fs path only; local path unaffected): (1) the backend directory walk in
  `glob_files`/`search_text` decides entry type via `stat` (which follows symlinks), so an in-boundary
  symlink cycle could recurse until PATH_MAX — now depth-capped so it terminates; (2) `edit_file`'s
  backend read mapped every failure to `not_found` — now only a genuinely missing file (`FileNotFoundError`)
  maps to `not_found`; any other read error (e.g. a directory, a permission error) propagates (fail-loud),
  matching the local path's ENOENT-only classification.

## 0.15.0

### Minor Changes

- 324835f: M15 — complete the surface-agnostic tool injection. `search_text`, `glob_files`, and `edit_file` now
  accept an optional `filesystem` (`FilesystemProvider`), joining `shell_exec`/`git_diff` (`sandbox`) and
  `interactive_shell`/`write_stdin` (`interactive`). When a backend is injected the recursive walk / read
  / backup / write go through it in project-relative path space (so the tool runs unchanged on a local
  disk, a cluster container, or a Tauri desktop); when omitted the local `fs` path is byte-identical to
  before. Backward compatibility is proven by conformance tests that run each tool through the real
  `LocalFilesystem`/`LocalSandbox` backends and assert identical output to the local path. Additive — no
  breaking change.

## 0.11.1

### Patch Changes

- 453ad2d: SE43 — system-design audit fixes (public-surface changes).

  - **`loopzero-sdk` (minor):** the shared persistence kernel is now reachable from the sanctioned public `loopzero-sdk/persistence` barrel — `withCwdMutex`, `sanitizeFts5Query`, and `PersistenceSchema` are added (joining `replaceFileAtomic` / `openSqliteResilient` / `atomicWriteText` / `atomicWriteJson`). The `loopzero-sdk/internal/persistence` export is now **deprecated**: it re-exports its full surface unchanged for one release (back-compat) and is scheduled for removal in a future major. No breaking change; existing imports keep working.
  - **Satellites (patch):** `sdk-tools` / `sdk-memory` / `sdk-cache` / `sdk-handoff` / `sdk-budget` tightened their `loopzero-sdk` peer-range floor from `>=1.7.0` to `>=4.0.0`, matching the v4-only surfaces they import (prevents a non-workspace install resolving an incompatible old sdk).

## 0.11.0

### Minor Changes

- SE38 (#119) — `createTodolistTool()` is now session-aware: it scopes its items by the
  run's `ctx.threadId`, so one tool object served to many sessions from a single process
  (the multi-tenant server shape) no longer leaks one session's list into another. When no
  `threadId` is present (single-session CLI usage) every call shares one default session, so
  existing behavior is unchanged. `handler` accepts an optional 2nd `ctx` argument and
  `getItems(threadId?)` is session-scoped — both additive/back-compatible.

## 0.10.0

### Minor Changes

- 2606c98: SE37 — Reasoning ergonomics. Ships `ReasoningTools.create()` (`think`/`analyze` scratchpad tools, from `loopzero-sdk` core, re-exported by `loopzero-sdk-tools`) and a lightweight `AgentOptions.reasoning?: boolean` flag. When `reasoning: true`, the agent gets a chain-of-thought preamble prepended to its system prompt AND the reasoning tools auto-attached, turning a non-reasoning model into a reason→act→observe loop using the SAME model (reuses the existing tool loop; no new runtime). Inert (with a one-time warn) when a native reasoning model is configured (`model.params: [{ id: "thinking" }]`) — native reasoning wins, no double-reasoning. Default off; byte-identical behaviour when unset. Validated REAL on OpenRouter: `reasoning: true` drove the `think` tool and answered the "9.11 vs 9.9" trap correctly (9.9).

## 0.9.1

### Patch Changes

- 9dc221b: SE31 gap closure — wire the read-side file factories to the optional `filesystem` backend. `createReadFileTool` and `createListDirTool` now accept the same optional `filesystem` provider as `createWriteFileTool`, so a per-request / multi-tenant root isolates READS and LISTINGS too (previously only writes routed through the backend). Omitted ⇒ identical current behavior (local process fs). `createGlobTool` / `createSearchTextTool` remain on local fs in v1 — they need recursive traversal the minimal non-recursive `FilesystemBackend` seam does not expose (deferred follow-up).

## 0.9.0

### Minor Changes

- 3af329f: **SE31 — `Filesystem` provider seam (`loopzero-sdk/filesystem`).**

  A pluggable filesystem _storage_ provider, the storage-side twin of `loopzero-sdk/sandbox`. `FilesystemBackend` is an abstract class with four methods (`readFile` / `writeFile` / `stat` / `list`), an `exists()` derived on the base, a boundary `basePath`, a `readOnly` flag, structured `stat().mtimeMs` (the read-before-write oracle for SE32), and typed errors (`FileNotFoundError` / `FilesystemSecurityError` / `FilesystemReadOnlyError` / `StaleFileError`). `LocalFilesystem` is the local-process implementation, boundary-enforced by reusing the core path-guard (traversal + symlink escape → `FilesystemSecurityError`). `FilesystemProvider` + `resolveFilesystem` support a per-request resolver `(ctx) => FilesystemBackend` for multi-tenant roots.

  Unlike `SandboxBackend` (whose file ops shell out via `execute`, require command execution, and give no structured `stat`), a `FilesystemBackend` serves a filesystem-only workspace with no sandbox — see ADR 0011 for why file ops are NOT routed through `SandboxBackend`. `loopzero-sdk-tools`' `createWriteFileTool` now accepts an optional `filesystem` backend (writes route through it; omitted ⇒ identical local-`projectRoot` behavior). This is the backend seam, NOT a bundled `Workspace` and NOT a new toolset — bring-your-own-tools stands; `mounts`/FUSE, S3/GCS, and LSP remain out of core. (SDK Evolution roadmap SE31.)

- 84df83a: **SE32 — read-before-write safety (`requireReadBeforeWrite` + `ReadTracker`).**

  An opt-in guard on `createWriteFileTool` that refuses to blindly overwrite a file the agent has not seen. A per-run `ReadTracker` (exported from `loopzero-sdk-tools`) records each file's mtime when `createReadFileTool` reads it; when `createWriteFileTool` is created with `{ requireReadBeforeWrite: true, readTracker }`, a write is refused with `read_required` if the existing file was never read, or `stale_file` if it changed on disk since it was read. A NEW file writes freely (nothing to clobber). Default OFF — omitting the flag preserves current behavior exactly.

  Works on both the local `projectRoot` path and the SE31 `filesystem` backend path (the backend also gets `expectedMtime` forwarded so it re-checks at write time — TOCTOU defense). The tracker is deliberately per-instance, not a global singleton, so state never leaks across runs. `edit_file` already has implicit read-before-write safety via `old_string` content matching, so the guard targets the blind-overwrite path (`write_file`). Refusals surface as `FileReadRequiredError` / `StaleFileError`. (SDK Evolution roadmap SE32.)

## 0.8.0

### Minor Changes

- ac3f77d: loopzero-sdk: resolveModelCapabilities catalog gains cheap OpenRouter slugs (qwen3-coder, deepseek v4-flash/v3.2, glm-4.7-flash, gemini-2.5-flash-lite/pro) so they resolve real context windows instead of the 4096 default. loopzero-sdk-tools: new createGenericHttpSearchAdapter (env-keyed generic HTTP WebSearchCallback alongside Brave); buildEnvContext gains git-branch detection + an injectable clock. loopzero-sdk-cache: ships createLexicalEmbedder (zero-dependency token-hash lexical embedder built-in).

## 0.7.0

### Minor Changes

- 5bd2f9c: loopzero-sdk: `shouldCompact`/`ShouldCompactInput` gains an optional `maxOutput` output-reserve term (`estimated >= contextWindow - buffer - (maxOutput ?? 0)`), defaulting to today's behavior. `AgentOptions.plugins` now also accepts an array of code `Plugin` objects (matching the runtime + docs), not only `{ enabled }`. loopzero-sdk-tools: `renderToolList` gains an optional `{ mode: "full" | "summary" | "names" }` — `"full"` (default) is the existing `<tools>` XML; `"summary"` renders `- name: <first sentence>`; `"names"` renders `- name`.

## 0.6.0

### Minor Changes

- 6d65983: `createWebFetchTool` gains a redirect policy + injection seam.

  - **`maxRedirects?: number`** — caps redirect hops (each SSRF-screened). Default 5 (unchanged). Set `0` to BLOCK ALL redirects (strict no-redirect policy for untrusted, model-chosen URLs).
  - **Distinct `redirect_blocked` error** — a refused redirect now returns `{ ok:false, error:'redirect_blocked' }`, split from `ssrf_blocked` (a blocked private/reserved host). New exported `RedirectBlockedError`; `screenedFetch` throws it on redirect-limit exhaustion (was `SsrfBlockedError("too many redirects")` — a minor, more-precise error refinement).
  - **Injectable `fetchImpl?` / `lookup?`** — drive the tool's redirect + SSRF paths deterministically in tests with no real network/DNS (the seam `screenedFetch` already had, now on the tool surface).

  Additive + backward-compatible: absent options ⇒ today's behavior; `ssrf_blocked`/`invalid_url`/`timeout`/`too_large` codes + return shape unchanged. Lets a consumer (loopcode) replace an app-side SSRF/redirect wrapper with `createWebFetchTool({ maxRedirects: 0 })`.

## 0.5.0

### Minor Changes

- 6dc0e26: Add `withShellExitGuidance` — a guidance wrapper for `shell_exec` soft failures.

  `injectGuidance`/`withDefaultGuidance` inject an actionable `guidance` hint only on `{ ok:false, error }` results (by design). But `shell_exec` returns `{ ok:true, exit_code }` — a non-zero `exit_code` is a SOFT failure (the tool ran, the command failed) that the ok:false-only injector does not cover. `withShellExitGuidance(tool)` wraps `shell_exec` so a `{ ok:true, exit_code≠0 }` result gains a `guidance` hint ("The command exited N. Read the stderr above, fix the cause, then retry."). ADDITIVE, IDEMPOTENT, NEVER-THROW; a no-op for any other tool, for `exit_code 0`, and for non-JSON output. Composes after `withDefaultGuidance` (disjoint domains — no double-injection). Lets consumers drop app-side shell-exit guidance reimplementations.

## 0.4.0

### Minor Changes

- bd10da3: SOTA default descriptions for the 9 built-in tools (`read_file`/`write_file`/`edit_file`/`glob_files`/`search_text`/`shell_exec`/`todolist`/`web_fetch`/`web_search`).

  Each tool's default `description` is upgraded from terse mechanics-only copy to rich, behavior-accurate ACI copy (preconditions, when-to-prefer-which-tool, return shape) — the Agent-Computer Interface the model reads to choose tools, which measurably improves tool-selection. Every claim is verified against the tool's own handler (e.g. `search_text` is described as LITERAL + CASE-SENSITIVE because it matches via `line.includes`; `web_fetch` is described as SSRF-guarded because `screenedFetch` defaults `allowPrivateHosts: false`), so the description lives next to the implementation it describes and cannot drift. Descriptions are generalized (no app-specific cross-tool references). `edit_file` now also ENFORCES the documented `old_string !== new_string` precondition (a no-op edit returns `{ ok: false, error: "no_change" }` instead of a misleading `replacements: 1`), so the description matches behavior. Otherwise no API change: same factory signatures, same return shapes; only the default description string changed. Consumers no longer need to override these descriptions app-side — `withDescription` remains for genuine per-consumer customization. Added `tests/sota-descriptions.test.ts` asserting each description's load-bearing behavioral phrases.

## 0.3.0

### Minor Changes

- 986f340: V3-1 — harden `catastrophicShellReason` to loopcode's security-reviewed shell-guard. The `shell_exec` guardrail previously missed 18 of 42 catastrophic commands (empirical probe): `git reset --hard`, `git clean -fd`, secret-file exfiltration (`cat .env | curl`, `tar ~/.aws | nc`), command-substitution / eval RCE (`eval "$(curl)"`, `. <(curl)`, `bash -c "$(curl)"`), `find / -delete` / `-exec rm`, `truncate /dev/sda`, and a range of `rm -rf` targets (`~/sub`, `/usr/local`, `../..`, `$HOME/x`, flags after the operand, any absolute non-scratch path). The rules are ported from loopcode's hardened guard (proven by a 42-blocked + 24-allowed corpus at 0 misses / 0 false-positives) as a SUPERSET — the SDK's extra screens (recursive `chmod`/`chown` on a root path, extra block-device families, `//` collapse) are kept, and the segment splitter now also covers `&` and newlines. Reason strings widened to describe each category; the public API (`catastrophicShellReason(cmd): string | null`, `CatastrophicCommandError`) is unchanged. No new dependency.

## 0.2.0

### Minor Changes

- b392b02: M3-5 — ACI description override + render `<tools>` (plan `m3-aci-tools`).

  Two pure, zero-dependency ACI helpers in `loopzero-sdk-tools`:

  - `withDescription(tool, description)` — returns a new `CustomTool` with the LLM-facing description replaced (name/inputSchema/handler preserved); the original tool is not mutated. Tune a built-in tool's wording without re-implementing it.
  - `renderToolList(tools)` — renders a `<tools>` block (name + description per tool) from the SAME `CustomTool[]` the agent runs, so the list cannot drift from the real tools (single source of truth). XML-escaped, empty-safe (`<tools></tools>`), never throws. It is a system-prompt orientation aid — the provider schema stays each tool's `inputSchema`.

  Zero new dependencies.

- 9a7ab99: M3-2 — catastrophic-command guardrail for `shell_exec` (secure by default; plan `m3-catastrophic-shell`).

  `createShellTool()` now screens every command against a segment-aware deny-list **by default**. A command that, in any segment (across `;`/`&&`/`||`/pipe chains, behind `sudo`/`env`, or piped into a shell), matches a catastrophic pattern returns `{ ok: false, error: "catastrophic_command", reason }` instead of executing. The screened set: `rm -rf` of a root/home/glob or top-level system-dir target (`/`, `~`, `$HOME`, `/etc`, `/usr`, … — relative paths like `./build` stay allowed), `curl`/`wget` piped into `sh`/`bash`, `mkfs`, `dd` writing to a device, the `:(){ :|:& };:` fork bomb, `git push --force` (including the `+refspec` form; `--force-with-lease` allowed), `chmod`/`chown -R` on a root path, and redirects to a block device. Matching is at COMMAND POSITION (the executable, not an arbitrary substring), so a mention like `echo "rm -rf /"` is not over-blocked.

  **Behavior change:** agents running catastrophic commands now get `catastrophic_command`. Opt out for legitimate destructive power flows with `createShellTool({ allowCatastrophic: true })`.

  This is a heuristic GUARDRAIL, not a sandbox — it is bypassable by obfuscation and is POSIX-only (Windows PowerShell out of scope). Also exports the reusable primitives `catastrophicShellReason` and `CatastrophicCommandError`. Zero new dependencies (in-house segment tokenizer).

- 51bf3ae: M3-6 — composable command-permission policy layer (plan `m3-command-policy`).

  A small, pure, zero-dependency policy layer that builds on the `shell_exec` catastrophic guardrail (M3-2):

  - `type CommandPolicy = (command) => string | null` — a deny reason, or `null` to allow.
  - `denyCatastrophicCommands()` — a policy composing `catastrophicShellReason` (no duplicated deny-list).
  - `commandDenialReason(command, policies)` — first deny reason across the array (deny-wins); `null` if all allow; an empty array denies nothing.
  - `isCommandAllowed(command, policies)` — the boolean view.

  Framework-agnostic — wire it at your permission layer (e.g. inside a `pre_tool_call` hook). Inherits the guardrail's honesty (a heuristic gate, not a sandbox). Zero new dependencies.

- 6ef9eae: M3-3 — repo-map / env-context builders (plan `m3-repo-map`).

  `loopzero-sdk-tools` now exports two `node:fs`-only, char-bounded, **never-throw** string builders that orient an LLM coding agent in one call:

  - `buildEnvContext(cwd)` — an `<env>` block: working directory, platform/arch, Node version, is-git (detected via the presence of `.git`, no `git` subprocess), today's date, project docs found (`AGENTS.md`/`CLAUDE.md`/`README.md` with a bounded head), and detected manifests.
  - `buildRepoMap(cwd, { budget, ignore, maxDepth })` — a depth-first directory tree bounded by `budget` (default 8000 chars, `… (truncated)` marker), `maxDepth` (default 4), and a per-directory cap. Default ignores (`node_modules`/`.git`/`dist`/`.loopscale`/`.next`/`build`/`coverage`/`target`/`out` + dot-entries) merge with the caller's `ignore`. Directory symlinks are listed as leaves (not followed) so symlink loops cannot hang the walk.

  Both NEVER throw — a missing/unreadable path yields an `(unavailable)` marker; an unreadable sub-directory is skipped. A best-effort orientation aid (not a complete or `.gitignore`-aware listing — deferred). Zero new dependencies (`node:fs`/`node:path` only).

- 5c40feb: M3-4 — rich tool errors / self-correction guidance (plan `m3-rich-errors`).

  `loopzero-sdk-tools` now exports a composable wrapper that adds an LLM-actionable `guidance` hint to a failing tool result so the model can self-correct:

  - `withToolResultGuidance(tool, guidance)` — wraps any `CustomTool`; on an `{ ok:false, error }` result it adds a `guidance` string from the `guidance` map (keyed by error code), preserving name/description/inputSchema.
  - `withDefaultGuidance(tool)` — pre-bound to `DEFAULT_TOOL_GUIDANCE`, a curated map for the common codes (`not_found`, `path_traversal`, `forbidden_path`, `no_match`, `timeout`, `invalid_url`, `ssrf_blocked`, `catastrophic_command`, `binary_file`, `too_large`).
  - `injectGuidance(output, guidance)` — the pure underlying transform.

  Injection is ADDITIVE (only on `ok:false`), IDEMPOTENT (never overwrites existing `guidance`), and NEVER-THROW: non-JSON output, `ok:true`, non-object JSON, or an unknown code is returned unchanged. Compose over the built-in tools or your own — no factory edits. Zero new dependencies.

- f7f67d0: M3-1 — SSRF guard for `web_fetch` (secure by default; plan `m3-ssrf-guard`).

  `createWebFetchTool()` now screens every request and every redirect hop against an SSRF block-list **by default**. A URL whose host resolves to a private/loopback/link-local/CGNAT/cloud-metadata/reserved address (IPv4 or IPv6, including IPv4-mapped `::ffff:` and DNS names resolving to such) returns `{ ok: false, error: "ssrf_blocked" }`. Redirects use `redirect:"manual"` with per-hop re-screening (a redirect to `127.0.0.1`/`169.254.169.254` is blocked, not followed); non-http(s) redirect targets are rejected. Resolves ALL A-records (multi-record evasion) and unwraps IPv4-mapped IPv6.

  **Behavior change:** requests to localhost/private hosts are now blocked. Opt out for trusted local-dev tooling with `createWebFetchTool({ allowPrivateHosts: true })`.

  Also exports the reusable screening primitives `resolveAndScreen`, `isBlockedIp`, `screenedFetch`, and `SsrfBlockedError`. Node `dns`/`net` builtins only — zero new dependencies.

- 30ad16e: M3-7 — Brave web-search provider adapter (plan `m3-websearch-adapter`).

  `createWebSearchTool` is provider-agnostic; `loopzero-sdk-tools` now ships one concrete env-driven adapter:

  - `createBraveWebSearchAdapter({ apiKey?, fetchImpl?, endpoint? })` — a `WebSearchCallback` backed by the Brave Search API. The key defaults to `process.env.BRAVE_API_KEY` (throws a typed `ConfigurationError` code `no_api_key` at creation if absent — fail-early). `fetchImpl` is injectable (default `globalThis.fetch`) for offline testing. Maps Brave's `web.results[]` to `{ title, url, snippet }` (empty-safe); a non-ok HTTP response throws, which `createWebSearchTool` surfaces as `{ ok:false, error:"search_failed" }`.

  Plug it in with `createWebSearchTool({ search: createBraveWebSearchAdapter() })` — the tool stays provider-agnostic (additional providers like Tavily are a follow-up). Uses a plain `fetch` (the endpoint host is fixed; no SSRF surface). Zero new dependencies.

- 0fe0f28: M4-4 — generic session artifact store + opt-in plan-mode persistence (plan `m4-artifact-store`).

  - `createSessionArtifactStore({ dir, idStrategy?, extension? })` → `{ write, read, has, list, path }`. A generic, id-keyed, atomic artifact store generalizing the per-run session-summary writer. `write(id, content)` persists `<dir>/<idStrategy(id)><extension>` via `replaceFileAtomic` and returns the path; `read` returns the content or `undefined` (never throws); `has`/`list` enumerate; `path(id)` is traversal-safe. Default `idStrategy` is `safeFilenameForId` (+ `safePathJoin`), so a `../escape` id can never write outside `dir`. Reads never throw; writes fail loud. Zero new dependencies.
  - `createPlanModeTool({ artifactStore, artifactId? })` — a new OPT-IN overload whose async handler persists the submitted `plan` to the store on `exit` (returns `{ ok, mode, message, persisted, path }`). The zero-arg `createPlanModeTool()` is unchanged (synchronous handler, no disk). Only a non-empty `plan` on `exit` is persisted; `enter`/`status` never write.

- 0d07f29: M4-5 — `todolist` structured items (latent bug fix) + `todoItemsToPlanNodes` adapter (plan `m4-todo-plan-nodes`).

  - **Fix:** the `todolist` tool returned only a formatted `items_summary` STRING — never the structured `items` array — so a consumer parsing the result to render a plan/UI always recovered `[]`. Every list-bearing result now ALSO carries `items: TodoItem[]` (a snapshot copy), alongside the preserved `items_summary`. `getItems()` + error/`fail` shapes are unchanged.
  - **Add:** `todoItemsToPlanNodes(items: readonly TodoItem[]): PlanNode[]` — a versioned, pure adapter mapping each item to `{ id, label: title, status }` (timestamps dropped, order preserved) + the `PlanNode` type. Replaces consumer-side hand-rolled mappers.

  Zero new dependencies.

All notable changes to `loopzero-sdk-tools` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- The SearXNG adapter rejects an answer with no results that lists `unresponsive_engines`, naming each engine and its reason, so `web_search` reports a failed search instead of an empty one.
- The SearXNG adapter explains an HTTP 403 as a missing `json` entry in the instance's `search.formats`.

### Added

- `web_fetch` extraction mode: with `contentExtractor: createReadableContentExtractor()` from the new `loopzero-sdk-tools/web-fetch-readable` subpath, the model can pass `extract_mode: "markdown" | "text"` and `max_chars` and receive the page's main content (Mozilla Readability) with its title, byline, site name, excerpt, date and language, absolute links and an explicit truncation marker. It refuses with `unsupported_content_type`, `no_readable_content`, `extractor_missing` or `extraction_failed`. `@mozilla/readability`, `linkedom` and `turndown` are optional peers.
- `loopzero-sdk-tools/github`: `github_commits`, `github_actions` and `github_checks`, read-only tools for commit history and diffs, workflow runs, jobs and the tail of a job log, and the checks of a pull request or ref.
- `huggingface_read` reads one repository file when given `path`; a file stored in LFS comes back as a pointer with its size.
- `loopzero-sdk-tools/voice`: speech synthesis and transcription over OpenAI-compatible `/audio/speech` and `/audio/transcriptions`, and a transcriber that sends `input_audio` to a chat model, failing with a typed `VoiceProviderFailure`.
- `loopzero-sdk-tools/xai-code-execution`: `createXaiCodeExecutionTool` (`code_execution`) runs a Python analysis task in xAI's server-side sandbox through the Responses API. It returns the answer, each interpreter run (code, logs, image URLs) and the usage, and fails with xAI's error body attached. The key is required and never read from the environment, since every call is billed.
- `loopzero-sdk-tools/github`: `github_read` reads a file or directory at a ref, or an issue or pull request with its comments and review comments; `github_search` searches code, issues and pull requests, or repositories. The token is optional, goes only to `api.github.com` and is never returned. Failures are typed, and `rate_limited` names `reset_at` and `retry_after_seconds`.
- `loopzero-sdk-tools/huggingface`: `huggingface_search`, `huggingface_read` and `huggingface_papers` search and read Hub models, datasets and Spaces, with the card text bounded, and list, search or read papers. The optional token goes only to `huggingface.co`.
- `createApplyPatchTool`, `createViewImageTool`, `createReadPdfTool` and `createExtractDocumentTool` accept `filesystem`. Reads, writes, deletes and moves go through the injected backend and never touch the local disk; confinement to `projectRoot` and the size limits still apply.
- `apply_patch` answers `read_only` for a read-only `filesystem` backend, with nothing written.

### Changed

- The `loopzero-sdk` peer range is `>=0.2.0 <1.0.0`.

### Removed

- `createComputerTool` and the xwd decoder (`xwdToPng`, `readXwdHeader`, `XWD_LIMITS`, `XwdFormatError`, `XwdNotWrittenError`, with their option and header types) left the root entry for the new `loopzero-sdk-tools/computer` sub-path, with unchanged signatures. This brings `dist/index.js` from 40568 to 37294 gzipped bytes, under its 38000 budget (getloopscale/loopzero-sdk#10).

## [0.1.0] — 2026-06-08

### Added

- Initial extraction from `loopzero-sdk@1.7.0` `src/tools/` directory.
- Public factories:
  - `createReadFileTool({ cwd })`
  - `createListDirTool({ cwd })`
  - `createSearchTextTool({ cwd })`
  - `createGitDiffTool({ cwd })` — requires `simple-git` peer
  - `createRunVitestTool({ cwd })` — requires `vitest` peer
  - `createSubprocessTool({ cwd })`
- Path-scope helpers: `checkPathScope`.
- Security: inline `isForbiddenPath` blocklist primitive (avoid coupling to `loopzero-sdk/internal/security`).
- Peer-deps: `loopzero-sdk@>=1.7.0`, optional `simple-git` and `vitest`, `zod@^3.25.0 || ^4.0.0`.

### Notes

- `loopzero-sdk/tools` sub-path is removed in `loopzero-sdk@2.0.0`; consumers move to `loopzero-sdk-tools`.
- All 6 unit tests from `packages/sdk/tests/tools/{git-diff,list-dir,read-file,run-vitest,search-text,sub-export-smoke}.test.ts` migrated.
- Sub-export smoke test rewritten to assert the new package barrel surface.
