# loopzero-sdk-tools

Built-in tools for `loopzero-sdk` agents. File system, git, subprocess, search-text, vitest runner. Each tool is a factory that returns a `CustomTool` ready to drop into `Agent.create({ tools: [...] })`.

Extracted from `loopzero-sdk@1.7.0` as part of the SDK 2.0 package split.

The exported TypeScript types cover every tool + guard primitive (`buildRepoMap`, `isBlockedIp`, `screenedFetch`, `catastrophicShellReason`, ...) with import paths and examples.

## Install

```bash
pnpm add loopzero-sdk loopzero-sdk-tools

# Optional peers if you use the corresponding tool:
pnpm add simple-git    # for createGitDiffTool
pnpm add vitest        # for createRunVitestTool
```

## Quick start

```typescript
import { Agent } from "loopzero-sdk";
import {
  createListDirTool,
  createReadFileTool,
  createSearchTextTool,
  createTodolistTool,
} from "loopzero-sdk-tools";

const agent = await Agent.create({
  model: { id: "openai/gpt-4o-mini" },
  tools: [
    createReadFileTool({ cwd: process.cwd() }),
    createListDirTool({ cwd: process.cwd() }),
    createSearchTextTool({ cwd: process.cwd() }),
    createTodolistTool(), // every factory result is a `CustomTool`: no cast needed
  ],
});

await agent.send("List the TypeScript files in src/ and read the largest one");
```

## Available tools

| Factory | What it does | Optional peer |
|---|---|---|
| `createReadFileTool` | Read a file under `cwd`, with sensitive-file blocklist (`.env`, lock files, `node_modules`, `.git`). | — |
| `createListDirTool` | List directory contents under `cwd`. Skips forbidden paths. | — |
| `createSearchTextTool` | grep-style search across files under `cwd`. | — |
| `createGitDiffTool` | Show git diff (staged / working tree / range). | `simple-git` |
| `createRunVitestTool` | Run vitest with JSON reporter; return structured results. | `vitest` |
| `createSubprocessTool` | Spawn a child process with timeout + abort + cleanup. | — |

### `projectRoot` and `baseDir`

`createWriteFileTool`, `createEditFileTool` and `createApplyPatchTool` take `projectRoot`, the boundary every resolved path is checked against. They also take an optional `baseDir`: the base for *relative* paths in the model's input (default `projectRoot`). It must be `projectRoot` or a directory inside it, otherwise construction throws a `BaseDirOutsideProjectRootError` naming both paths. Absolute paths are unchanged, and the `.env` / `.git` refusals still apply to a relative path resolved against `baseDir`. Use it when `projectRoot` is widened (a monorepo root, `/`) but `hello.txt` should land in the working directory:

```ts
createWriteFileTool({ projectRoot: "/", baseDir: "/home/me/app" }); // "hello.txt" -> /home/me/app/hello.txt
```

### Storage other than the local disk

The file tools take an optional `filesystem`: a `FilesystemBackend` from `loopzero-sdk/filesystem`, or a function that returns one per request. With it set, the tool reads and writes through the backend and never touches the local disk, so the agent's workspace can live on a remote host or in memory. `apply_patch` also needs the backend to implement `deleteFile` and `rename`, and `view_image`, `read_pdf` and `extract_document` need `readFileBytes`. These are optional backend operations; `LocalFilesystem` implements all three. A backend without one fails at construction (or, behind a resolver, on the first call) with `FilesystemUnsupportedOperationError` naming what is missing.

```ts
const fs = new LocalFilesystem({ basePath: "/srv/workspace" }); // or your own FilesystemBackend
createApplyPatchTool({ projectRoot: "/srv/workspace", filesystem: fs });
createViewImageTool({ projectRoot: "/srv/workspace", filesystem: fs });
```

## Security guard rails

All tools validate paths against the universal forbidden-path blocklist:

- `.env`, `.env.<anything>` (except `.env.example`)
- `.git/`, `node_modules/`, `.loopscale/`
- Lock files (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lockb`)

Sub-shell tools (`subprocess`, `git-diff`, `run-vitest`) use timeout + AbortController + spawned-process cleanup to avoid zombies.

## How it fits with `loopzero-sdk`

- **Foundation:** `Tool.create` and the `CustomTool` type come from `loopzero-sdk`.
- **No kernel coupling:** sdk-tools never imports from `loopzero-sdk/internal/runtime` or the agent loop.
- **Path-guard inline:** the small `isForbiddenPath` helper is inlined here (rather than importing from `loopzero-sdk/internal/security`) so sdk-tools is self-contained for the security-critical check.

## Migration from `loopzero-sdk@1.x`

Before (1.x):

```typescript
import { createReadFileTool } from "loopzero-sdk/tools";
```

After (2.x):

```typescript
import { createReadFileTool } from "loopzero-sdk-tools";
```

See the monorepo `CHANGELOG.md` for the 1.x → 2.0 package-split migration notes.

## `xwdToPng`

`xwdToPng`, `readXwdHeader` and `createComputerTool` are imported from `loopzero-sdk-tools/computer`.

Decodes the X Window Dump that Xvfb keeps under `-fbdir` into a PNG:

```ts
import { xwdToPng, XwdNotWrittenError } from "loopzero-sdk-tools/computer";

try {
  const { png, width, height } = xwdToPng(new Uint8Array(await readFile(path)), path);
} catch (err) {
  if (err instanceof XwdNotWrittenError) {
    // Xvfb is still writing the file: read it again shortly.
  } else throw err;
}
```

Only ZPixmap dumps at 24 or 32 bits per pixel are accepted. Header fields are checked against
`XWD_LIMITS` (header 100 to 4096 bytes, at most 65,536 colormap entries, each side 1 to 16,384,
at most 33,554,432 pixels) before any pixel buffer is allocated. A refusal is an `XwdFormatError`
naming the file, the field and its value; a file shorter than its header or pixel data raises
`XwdNotWrittenError` (a subclass), which is safe to retry. `readXwdHeader` returns just the parsed header.

## `createComputerTool`

A computer-use tool for an X11 desktop: `screenshot`, `mouse_move`, `left_click` and `type`.

```ts
import { createComputerTool } from "loopzero-sdk-tools/computer";

const computer = createComputerTool({
  display: ":99",
  framebuffer: "/tmp/xvfb-fb/Xvfb_screen0",
  // Turn the PNG into text for the model; wire a vision model here.
  describe: async (png, { width, height, question, signal }) => myVision(png, question, signal),
});
```

Host requirements: Xvfb started with `-fbdir <dir>` (the XWD file it keeps there is `framebuffer`)
and `xdotool` on `PATH` (or pass `xdotool`). `describeTimeoutMs` (default 60000) bounds `describe`,
whose `signal` is aborted at the limit.

Guards: `xdotool` runs by argument vector with no shell, a 5 s timeout, the run's abort signal and an
environment of only `DISPLAY`, `PATH` and `XAUTHORITY`. `type` text is 1 to 500 characters with no
control character. Coordinates must lie inside the screen size read from the framebuffer header.
Pointer and typing actions run one at a time. A failure is thrown as an error naming the action and
the cause, which the SDK returns to the model as a tool error.

## GitHub and Hugging Face Hub tools

Two subpath entries give an agent read access to GitHub and to the Hugging Face Hub. Both use the
global `fetch` and add no dependency.

```ts
import { createGithubTools } from "loopzero-sdk-tools/github";
import { createHuggingfaceTools } from "loopzero-sdk-tools/huggingface";

const agent = await Agent.create({
  model: { id: "openai/gpt-4o-mini" },
  tools: [
    ...createGithubTools({ token: process.env.GITHUB_TOKEN }), // github_read, github_search
    ...createHuggingfaceTools({ token: process.env.HF_TOKEN }), // huggingface_search, huggingface_read, huggingface_papers
  ],
});
```

| Tool | Input | Returns |
|---|---|---|
| `github_read` | `url` (a github.com repository, `tree`, `blob`, `issues/<n>` or `pull/<n>` URL), or `repository` (`owner/repo`) with `path` and optional `ref`, or `repository` with `number`; `comments_page` | a file's text, a directory listing, or an issue or pull request with one page of comments (a pull request adds merge state, branches, diff size and review comments) |
| `github_search` | `scope` (`code`, `issues`, `repositories`), `query` in GitHub search syntax, optional `repository`, `page`, `per_page` (1 to 30) | `total_count`, `incomplete_results`, `next_page` and compact items; code results carry the matching fragments |
| `huggingface_search` | `kind` (`model`, `dataset`, `space`), optional `query`, `author`, `filter` (a Hub tag), `sort` (`downloads`, `likes`, `trending`, `created`, `modified`), `limit` (1 to 50) | ids, URLs, likes, downloads, tags and `has_more` |
| `huggingface_read` | `kind`, `id`, optional `revision`, `include_card` | metadata, file names and the README card without its YAML header |
| `huggingface_papers` | `arxiv_id` to read one paper, `query` to search, or neither for the daily list (optional `date`, `sort`); `limit` | paper ids, titles, authors and abstracts; a read adds the AI summary and the linked models, datasets and Spaces |

The token is optional for both services. Without one, GitHub allows 60 requests per hour per IP
and the Hub 500 per 5 minutes; with one, private repositories the token can see become readable.
GitHub code search needs a token, so `github_search` answers `token_required` for `scope: "code"`
without one and makes no request. The token is sent only to `https://api.github.com` or
`https://huggingface.co` and never appears in a result.

The model never picks the host. Each URL is built from validated parts of the input, and a
redirect is followed only while it stays on the same origin (a renamed repository on either
service redirects there). Every response is read up to `maxResponseBytes` (default 2 MiB) and
every returned text has its own bound: file text, issue body, comment, card and abstract are each
cut and flagged with a `*truncated` field. Files over 1 MB are refused as `too_large`, since the
GitHub contents API does not return their text.

Failures come back as `{ ok: false, error }` with a stable code: `invalid_arguments`,
`unsupported_url`, `not_found`, `gone`, `unauthorized`, `forbidden`, `rate_limited`,
`validation_failed`, `redirect_blocked`, `upstream_error`, `timeout`, `aborted`, `fetch_failed`,
`invalid_response`, `too_large` or `token_required`. `rate_limited` carries `reset_at` and
`retry_after_seconds` when the service sends them (GitHub's `x-ratelimit-reset` and
`retry-after`, the Hub's `RateLimit` header). The Hub answers 401 both for a private repository
and for one that does not exist, so its `unauthorized` result carries a `hint` saying so.

Each factory is also exported on its own (`createGithubReadTool`, `createGithubSearchTool`,
`createHuggingfaceSearchTool`, `createHuggingfaceReadTool`, `createHuggingfacePapersTool`) with
options for the name, description, timeout and output bounds.

## Voice

`loopzero-sdk-tools/voice` has speech synthesis, transcription and a realtime voice. None of them adds a
dependency, and none reads a key from the environment except the Deepgram ones (`DEEPGRAM_API_KEY`).

A synthesizer turns text into audio and plugs into `createTextToSpeechTool`. There is one for any
OpenAI-compatible endpoint and one each for ElevenLabs, Azure AI Speech and Google Cloud:

```typescript
import { createTextToSpeechTool } from "loopzero-sdk-tools";
import { createAzureSpeechSynthesizer } from "loopzero-sdk-tools/voice";

const synthesize = createAzureSpeechSynthesizer({
  apiKey: process.env.AZURE_SPEECH_KEY ?? "",
  region: "brazilsouth",
  voice: "pt-BR-FranciscaNeural",
});
const speak = createTextToSpeechTool({ projectRoot: process.cwd(), synthesize });
```

For captions that follow the voice, `createElevenLabsTimedSpeechSynthesizer` also returns each word with
its start and end in seconds. `createCachedSpeech` speaks a batch of lines and keeps the audio in a store,
so a line in the same voice is paid for once. It reserves the price of the lines it lacks in one call
before speaking any of them, and when the reservation is refused it speaks nothing:

```typescript
import {
  createCachedSpeech,
  createElevenLabsTimedSpeechSynthesizer,
  createFileSpeechCache,
} from "loopzero-sdk-tools/voice";

const speech = createCachedSpeech({
  synthesize: createElevenLabsTimedSpeechSynthesizer({ apiKey, voiceId, modelId }),
  cache: createFileSpeechCache(".cache/speech"),
  identity: [modelId, voiceId],
  price: (text) => (text.length / 1000) * usdPerThousandChars,
  spend: { reserve: (usd) => ledger.reserve(usd), release: (id) => ledger.release(id) },
});
const batch = await speech.speakAll(["First line.", "Second line."]);
if (batch.status === "over_cap") console.warn(`Needs US$${batch.costUsd} more than the cap allows`);
```

`spend` is any object with `reserve` and `release`. `reserve` answers a reservation id, or `null` when
the cost does not fit. The reservation goes back when the first line fails, and stays once a line was
paid for. `createMemorySpeechCache` keeps entries in the process instead of a directory. A music track
comes from `createElevenLabsMusicGenerator` in `loopzero-sdk-tools/media-generation`.

`createOpenAiRealtimeVoice` holds a spoken conversation over one connection. The model hears and speaks,
and it calls the tools you pass, which run in your process:

```typescript
import { createOpenAiRealtimeVoice } from "loopzero-sdk-tools/voice";

const voice = createOpenAiRealtimeVoice({
  apiKey: process.env.OPENAI_API_KEY ?? "",
  model: "gpt-realtime-2.1",
  instructions: "You answer questions about orders.",
  tools: [findOrder],
});
voice.on((event) => {
  if (event.type === "audio") speaker.write(event.audio);
  if (event.type === "speech_started") speaker.stop();
  if (event.type === "error") console.error(event.error);
});
await voice.connect();
microphone.on("data", (pcm) => voice.send(pcm));
```

Audio is mono 16-bit PCM at 24 kHz both ways. An agent's hooks, permissions and budget do not apply to
these tools, so pass only what the speaker may do. The connection is not reopened when it drops, and
OpenAI ends it after 60 minutes: `closed` says so.

## API reference

Every symbol this package exports, with the exact specifier to import it from, is in the generated
capability map that ships inside `loopzero-sdk`:

```
node_modules/loopzero-sdk/docs/harness-capability-map.md   # symbol -> import specifier
node_modules/loopzero-sdk/docs/error-codes.md              # every `code` an error can carry
```

Both are generated from the built type declarations, so they describe the version you installed
rather than the version someone wrote a page about.

## License

Apache-2.0.

## Choosing a web search adapter from the environment

`resolveWebSearchAdapter(env, { fetchImpl? })` picks one adapter from the `env` you pass (it never reads `process.env`) and returns `{ adapter, provider, secrets, offReason }`. Pass `secrets` to your output mask; wrap `adapter` with `createWebSearchTool({ search: adapter })`.

Precedence (blank values count as unset):

1. `LOOPZERO_SEARCH` — `brave`, `tavily`, `searxng:<http(s) url>`, `generic` or `off`. Wins over everything below.
2. `BRAVE_API_KEY` → Brave.
3. `TAVILY_API_KEY` → Tavily.
4. `LOOPZERO_SEARCH_API_URL` + `LOOPZERO_SEARCH_API_KEY` → generic HTTP.

With none set, `adapter` is undefined and `offReason` names the variables that would turn search on. A half-configured generic pair, an explicit choice missing its key, an invalid `searxng:` URL or an unknown `LOOPZERO_SEARCH` value throws `ConfigurationError` naming the variable, never its value.
