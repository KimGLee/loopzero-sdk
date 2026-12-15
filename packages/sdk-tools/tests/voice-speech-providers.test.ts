/**
 * The ElevenLabs, Azure and Google synthesizers against a fake `fetch` that answers what each
 * provider's reference documents (the pages are named in `src/speech-providers.ts`).
 */

import { describe, expect, it } from "vitest";

import {
  createAzureSpeechSynthesizer,
  createElevenLabsSpeechSynthesizer,
  createGoogleSpeechSynthesizer,
  type VoiceFetch,
  VoiceProviderFailure,
} from "../src/voice.js";

const KEY = "speech-provider-secret-0123456789";
const AUDIO = Uint8Array.from([0xff, 0xfb, 0x90, 0x44]);

function fake(answer: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl: VoiceFetch = async (url, init) => {
    calls.push({ url, init });
    return answer();
  };
  return { fetchImpl, calls };
}

const bytes = (type?: string) =>
  new Response(AUDIO, type === undefined ? {} : { headers: { "content-type": type } });

async function failureOf(call: Promise<unknown>): Promise<VoiceProviderFailure> {
  const error = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof VoiceProviderFailure)) throw new Error(`no failure: ${String(error)}`);
  return error;
}

describe("createElevenLabsSpeechSynthesizer", () => {
  it("posts the text to the voice and returns the audio", async () => {
    const { fetchImpl, calls } = fake(() => bytes("audio/mpeg"));
    const speak = createElevenLabsSpeechSynthesizer({
      apiKey: KEY,
      voiceId: "JBFqnCBsd6RMkjVDRZzb",
      modelId: "eleven_multilingual_v2",
      voiceSettings: { stability: 0.4 },
      fetchImpl,
    });

    expect(await speak("Olá")).toEqual({ audio: AUDIO, mimeType: "audio/mpeg" });
    expect(calls[0]?.url).toBe(
      "https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128",
    );
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["xi-api-key"]).toBe(KEY);
    expect(headers.authorization).toBeUndefined();
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      text: "Olá",
      model_id: "eleven_multilingual_v2",
      voice_settings: { stability: 0.4 },
    });
  });

  it("names the media type of the asked format when the answer has none", async () => {
    const { fetchImpl } = fake(() => bytes("application/octet-stream"));
    const options = { apiKey: KEY, voiceId: "v", fetchImpl };
    const wav = createElevenLabsSpeechSynthesizer({ ...options, outputFormat: "wav_24000" });

    expect((await wav("hi")).mimeType).toBe("audio/wav");
    expect(() =>
      createElevenLabsSpeechSynthesizer({ ...options, outputFormat: "pcm_24000" as "wav_24000" }),
    ).toThrow(/outputFormat pcm_24000 is not supported/);
  });

  it("keeps the provider's explanation of a refused request", async () => {
    const { fetchImpl } = fake(() =>
      Response.json(
        { detail: [{ loc: ["body", "text"], msg: "field required", type: "value_error" }] },
        { status: 422 },
      ),
    );
    const error = await failureOf(
      createElevenLabsSpeechSynthesizer({ apiKey: KEY, voiceId: "v", fetchImpl })("hi"),
    );

    expect(error.code).toBe("invalid_request");
    expect(error.detail.provider_message).toContain("field required");
  });
});

describe("createAzureSpeechSynthesizer", () => {
  it("posts the text as escaped SSML with the output format header", async () => {
    const { fetchImpl, calls } = fake(() => bytes("audio/mpeg"));
    const speak = createAzureSpeechSynthesizer({
      apiKey: KEY,
      region: "brazilsouth",
      voice: "pt-BR-FranciscaNeural",
      fetchImpl,
    });

    expect(await speak("P&D <break/>\u0007 'ok'")).toEqual({
      audio: AUDIO,
      mimeType: "audio/mpeg",
    });
    expect(calls[0]?.url).toBe("https://brazilsouth.tts.speech.microsoft.com/cognitiveservices/v1");
    expect(calls[0]?.init.headers).toMatchObject({
      "ocp-apim-subscription-key": KEY,
      "content-type": "application/ssml+xml",
      "x-microsoft-outputformat": "audio-24khz-96kbitrate-mono-mp3",
    });
    expect(new TextDecoder().decode(calls[0]?.init.body as Uint8Array)).toBe(
      "<speak version='1.0' xml:lang='pt-BR'><voice name='pt-BR-FranciscaNeural'>" +
        "P&amp;D &lt;break/&gt; &apos;ok&apos;</voice></speak>",
    );
  });

  it("refuses a region that is not one, so the key cannot leave for another host", () => {
    for (const region of [undefined, "", "evil.example/", "eastus.evil"]) {
      expect(() =>
        createAzureSpeechSynthesizer({ apiKey: KEY, region, voice: "en-US-AvaNeural" }),
      ).toThrow(/region must be an Azure region/);
    }
  });

  it("maps a wrong key to unauthorized", async () => {
    const { fetchImpl } = fake(() => new Response("", { status: 401 }));
    const speak = createAzureSpeechSynthesizer({
      apiKey: KEY,
      region: "eastus",
      voice: "en-US-AvaNeural",
      outputFormat: "riff-24khz-16bit-mono-pcm",
      fetchImpl,
    });

    expect((await failureOf(speak("hi"))).code).toBe("unauthorized");
  });
});

describe("createGoogleSpeechSynthesizer", () => {
  it("posts the synthesis request and decodes the base64 audio", async () => {
    const { fetchImpl, calls } = fake(() =>
      Response.json({ audioContent: Buffer.from(AUDIO).toString("base64") }),
    );
    const speak = createGoogleSpeechSynthesizer({
      apiKey: KEY,
      languageCode: "pt-BR",
      voice: "pt-BR-Neural2-A",
      audioEncoding: "OGG_OPUS",
      speakingRate: 1.2,
      fetchImpl,
    });

    expect(await speak("Olá")).toEqual({ audio: AUDIO, mimeType: "audio/ogg" });
    expect(calls[0]?.url).toBe("https://texttospeech.googleapis.com/v1/text:synthesize");
    expect((calls[0]?.init.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      input: { text: "Olá" },
      voice: { languageCode: "pt-BR", name: "pt-BR-Neural2-A" },
      audioConfig: { audioEncoding: "OGG_OPUS", speakingRate: 1.2 },
    });
  });

  it("refuses a text over 5000 bytes before any request, and an answer over the ceiling", async () => {
    const { fetchImpl, calls } = fake(() =>
      Response.json({ audioContent: Buffer.alloc(4096).toString("base64") }),
    );
    const options = { apiKey: KEY, languageCode: "pt-BR", fetchImpl };

    const text = await failureOf(createGoogleSpeechSynthesizer(options)("é".repeat(2501)));
    expect([text.code, text.detail.bytes]).toEqual(["too_large", 5002]);
    expect(calls).toHaveLength(0);

    const small = createGoogleSpeechSynthesizer({ ...options, maxAudioBytes: 16 });
    expect((await failureOf(small("hi"))).code).toBe("too_large");
  });

  it("refuses an answer without audio", async () => {
    const { fetchImpl } = fake(() => Response.json({}));
    const speak = createGoogleSpeechSynthesizer({ apiKey: KEY, languageCode: "en-US", fetchImpl });

    expect((await failureOf(speak("hi"))).detail.reason).toBe("no_audio_content");
  });
});
