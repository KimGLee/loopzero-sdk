/**
 * `createWhisperCliTranscriber`: whisper.cpp's `whisper-cli` run as a child process.
 *
 * Every test runs a real child process: small Node scripts stand in for `whisper-cli` and
 * `ffmpeg`, taking the flags whisper.cpp v1.9.5 documents (`examples/cli/cli.cpp`: `-m`, `-f`,
 * `-l`, `-t`, `-np`, `-nt`, `-otxt`, `-of`) and writing what the real programs write: the
 * transcript to `<-of>.txt`, one line per segment. The live test with the real binary is
 * `whisper-cli-live.test.ts`.
 */

import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type AudioClip, createWhisperCliTranscriber, VoiceProviderFailure } from "../src/voice.js";

let dir: string;
let modelPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "whisper-cli-test-"));
  modelPath = join(dir, "ggml-test.bin");
  await writeFile(modelPath, "model");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Write an executable Node script named `name` whose body runs with `args` in scope. */
async function fakeProgram(name: string, body: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(
    path,
    `#!${process.execPath}\nconst fs = require("node:fs");\nconst args = process.argv.slice(2);\nconst flag = (f) => args[args.indexOf(f) + 1];\n${body}\n`,
  );
  await chmod(path, 0o755);
  return path;
}

/** A whisper-cli that records its arguments and input size, then writes `segments` as the transcript. */
function fakeWhisper(segments: string): Promise<string> {
  return fakeProgram(
    "whisper-cli",
    `fs.writeFileSync(${JSON.stringify(join(dir, "whisper-call.json"))}, JSON.stringify({ args, inputBytes: fs.readFileSync(flag("-f")).length }));
fs.writeFileSync(flag("-of") + ".txt", ${JSON.stringify(segments)});`,
  );
}

/** An ffmpeg that copies `-i` to its last argument, with a marker byte appended. */
function fakeFfmpeg(): Promise<string> {
  return fakeProgram(
    "ffmpeg",
    `fs.writeFileSync(${JSON.stringify(join(dir, "ffmpeg-call.json"))}, JSON.stringify({ args }));
fs.writeFileSync(args[args.length - 1], Buffer.concat([fs.readFileSync(flag("-i")), Buffer.from([0x99])]));`,
  );
}

async function recorded<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(join(dir, file), "utf8")) as T;
}

const WAV: AudioClip = {
  data: new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2]),
  mediaType: "audio/wav",
};
const VOICE_NOTE: AudioClip = {
  data: new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1]),
  mediaType: "audio/ogg; codecs=opus",
};

async function failureOf(promise: Promise<unknown>): Promise<VoiceProviderFailure> {
  const error = await promise.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(VoiceProviderFailure);
  return error as VoiceProviderFailure;
}

describe("createWhisperCliTranscriber", () => {
  it("transcribes a WAV clip directly, joining whisper-cli's segment lines", async () => {
    const transcribe = createWhisperCliTranscriber({
      modelPath,
      binaryPath: await fakeWhisper(" Hello there.\n General Kenobi.\n"),
      ffmpegPath: join(dir, "no-ffmpeg-needed"),
    });

    const result = await transcribe(WAV);

    expect(result).toEqual({ text: "Hello there. General Kenobi." });
  });

  it("passes the model, language, threads and the no-timestamp text-output flags", async () => {
    const transcribe = createWhisperCliTranscriber({
      modelPath,
      binaryPath: await fakeWhisper("ok"),
      language: "pt",
      threads: 4,
    });

    await transcribe(WAV);

    const { args, inputBytes } = await recorded<{ args: string[]; inputBytes: number }>(
      "whisper-call.json",
    );
    expect(args.slice(0, 2)).toEqual(["-m", modelPath]);
    expect(args).toEqual(
      expect.arrayContaining(["-l", "pt", "-t", "4", "-np", "-nt", "-otxt", "-of"]),
    );
    expect(args[args.indexOf("-f") + 1]).toMatch(/input\.wav$/);
    expect(inputBytes).toBe(WAV.data.length);
  });

  it("detects the language when none is given", async () => {
    const transcribe = createWhisperCliTranscriber({
      modelPath,
      binaryPath: await fakeWhisper("ok"),
    });

    await transcribe(WAV);

    const { args } = await recorded<{ args: string[] }>("whisper-call.json");
    expect(args[args.indexOf("-l") + 1]).toBe("auto");
  });

  it("converts an Ogg/Opus voice note to 16 kHz mono WAV with ffmpeg first", async () => {
    const transcribe = createWhisperCliTranscriber({
      modelPath,
      binaryPath: await fakeWhisper("voice note"),
      ffmpegPath: await fakeFfmpeg(),
    });

    const result = await transcribe(VOICE_NOTE);

    const ffmpeg = await recorded<{ args: string[] }>("ffmpeg-call.json");
    expect(ffmpeg.args).toEqual(
      expect.arrayContaining(["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"]),
    );
    const whisper = await recorded<{ args: string[]; inputBytes: number }>("whisper-call.json");
    expect(whisper.args[whisper.args.indexOf("-f") + 1]).toMatch(/input-16k\.wav$/);
    expect(whisper.inputBytes).toBe(VOICE_NOTE.data.length + 1);
    expect(result.text).toBe("voice note");
  });

  it("removes its temporary directory after the call", async () => {
    const before = (await readdir(tmpdir())).filter((n) => n.startsWith("loopzero-whisper-"));
    const transcribe = createWhisperCliTranscriber({
      modelPath,
      binaryPath: await fakeWhisper("ok"),
    });

    await transcribe(WAV);

    const after = (await readdir(tmpdir())).filter((n) => n.startsWith("loopzero-whisper-"));
    expect(after.filter((n) => !before.includes(n))).toEqual([]);
  }, 30_000); // spawns a process; a full validate run took longer than the 5 s default

  it("rejects binary_not_found when whisper-cli is not installed", async () => {
    const transcribe = createWhisperCliTranscriber({
      modelPath,
      binaryPath: join(dir, "missing-whisper-cli"),
    });

    const failure = await failureOf(transcribe(WAV));

    expect(failure.code).toBe("binary_not_found");
    expect(failure.detail.binary).toBe(join(dir, "missing-whisper-cli"));
  });

  it("rejects binary_not_found when a clip needs ffmpeg and it is not installed", async () => {
    const transcribe = createWhisperCliTranscriber({
      modelPath,
      binaryPath: await fakeWhisper("ok"),
      ffmpegPath: join(dir, "missing-ffmpeg"),
    });

    const failure = await failureOf(transcribe(VOICE_NOTE));

    expect(failure.code).toBe("binary_not_found");
    expect(failure.detail.binary).toBe(join(dir, "missing-ffmpeg"));
  });

  it("rejects process_failed with the exit code and stderr tail when whisper-cli fails", async () => {
    const binaryPath = await fakeProgram(
      "whisper-cli",
      `process.stderr.write("error: failed to initialize whisper context\\n"); process.exit(3);`,
    );
    const transcribe = createWhisperCliTranscriber({ modelPath, binaryPath });

    const failure = await failureOf(transcribe(WAV));

    expect(failure.code).toBe("process_failed");
    expect(failure.detail.exit_code).toBe(3);
    expect(failure.detail.stderr_tail).toBe("error: failed to initialize whisper context");
  });

  it("rejects timeout and kills a whisper-cli that runs past the deadline", async () => {
    const binaryPath = await fakeProgram("whisper-cli", "setInterval(() => {}, 1000);");
    const transcribe = createWhisperCliTranscriber({ modelPath, binaryPath, timeoutMs: 300 });

    const failure = await failureOf(transcribe(WAV));

    expect(failure.code).toBe("timeout");
    expect(failure.detail.timeout_ms).toBe(300);
  });

  it("rejects aborted when the caller cancels", async () => {
    const binaryPath = await fakeProgram("whisper-cli", "setInterval(() => {}, 1000);");
    const transcribe = createWhisperCliTranscriber({ modelPath, binaryPath });
    const controller = new AbortController();

    const pending = transcribe(WAV, { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);

    expect((await failureOf(pending)).code).toBe("aborted");
  });

  it("rejects empty_transcript when whisper-cli hears no speech", async () => {
    const transcribe = createWhisperCliTranscriber({
      modelPath,
      binaryPath: await fakeWhisper("\n  \n"),
    });

    expect((await failureOf(transcribe(WAV))).code).toBe("empty_transcript");
  });

  it("rejects invalid_response when whisper-cli exits 0 without writing the text file", async () => {
    const binaryPath = await fakeProgram("whisper-cli", "process.exit(0);");
    const transcribe = createWhisperCliTranscriber({ modelPath, binaryPath });

    const failure = await failureOf(transcribe(WAV));

    expect(failure.code).toBe("invalid_response");
    expect(failure.detail.reason).toBe("no_transcript_file");
  });

  it("rejects invalid_request with model_not_found before starting any process", async () => {
    const transcribe = createWhisperCliTranscriber({
      modelPath: join(dir, "absent.bin"),
      binaryPath: await fakeWhisper("ok"),
    });

    const failure = await failureOf(transcribe(WAV));

    expect(failure.detail.reason).toBe("model_not_found");
    await expect(readFile(join(dir, "whisper-call.json"))).rejects.toThrow();
  });

  it("rejects too_large, empty_audio and unsupported_audio_type before starting any process", async () => {
    const transcribe = createWhisperCliTranscriber({
      modelPath,
      binaryPath: await fakeWhisper("ok"),
      maxAudioBytes: 4,
    });

    expect((await failureOf(transcribe(WAV))).code).toBe("too_large");
    expect(
      (await failureOf(transcribe({ data: new Uint8Array(), mediaType: "audio/wav" }))).code,
    ).toBe("empty_audio");
    expect(
      (await failureOf(transcribe({ data: new Uint8Array([1]), mediaType: "video/mp4" }))).code,
    ).toBe("unsupported_audio_type");
    await expect(readFile(join(dir, "whisper-call.json"))).rejects.toThrow();
  });

  it("refuses a blank modelPath or a threads count that is not a positive integer at build time", () => {
    expect(() => createWhisperCliTranscriber({ modelPath: " " })).toThrow(RangeError);
    expect(() => createWhisperCliTranscriber({ modelPath, threads: 0 })).toThrow(/threads/);
  });
});
