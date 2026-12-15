/**
 * The OpenAI realtime voice against a WebSocket server started in each test on 127.0.0.1
 * (`websocket-test-server.ts`): Node's own client, a real handshake, nothing reaching OpenAI. The
 * server events have the shapes of https://developers.openai.com/api/reference/resources/realtime
 * and of `openai-node`'s `src/resources/realtime/realtime.ts` (both read 2026-12-15).
 */

import { Tool } from "loopzero-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  createOpenAiRealtimeVoice,
  type OpenAiRealtimeVoiceOptions,
  type RealtimeVoice,
  type RealtimeVoiceEvent,
  VoiceProviderFailure,
} from "../src/voice.js";
import { startWebSocketServer, type TestServer, type TestSocket } from "./websocket-test-server.js";

const KEY = "sk-realtime-secret-key-0123456789";

type Json = Record<string, unknown>;

const servers: TestServer[] = [];
const voices: RealtimeVoice[] = [];

afterEach(async () => {
  await Promise.all(voices.splice(0).map((voice) => voice.close()));
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

/** What the client has sent so far, parsed. */
function sent(socket: TestSocket): Json[] {
  return socket.frames.map((frame) => {
    if (frame.kind !== "text") throw new Error("the realtime API takes text frames only");
    return JSON.parse(frame.text) as Json;
  });
}

const ofType = (socket: TestSocket, type: string): Json[] =>
  sent(socket).filter((event) => event.type === type);

/** A server that opens a session and accepts every `session.update`. */
async function serve(onEvent?: (socket: TestSocket, event: Json) => void): Promise<TestServer> {
  const server = await startWebSocketServer(
    (socket) => {
      socket.sendJson({ type: "session.created", event_id: "e1", session: { id: "sess_1" } });
      socket.onFrame((frame) => {
        if (frame.kind !== "text") return;
        const event = JSON.parse(frame.text) as Json;
        if (event.type === "session.update") {
          socket.sendJson({ type: "session.updated", event_id: "e2", session: event.session });
        }
        onEvent?.(socket, event);
      });
    },
    { path: "/v1" },
  );
  servers.push(server);
  return server;
}

async function connect(
  server: TestServer,
  extra: Partial<OpenAiRealtimeVoiceOptions> = {},
): Promise<{ voice: RealtimeVoice; events: RealtimeVoiceEvent[]; socket: TestSocket }> {
  const voice = createOpenAiRealtimeVoice({
    apiKey: KEY,
    model: "gpt-realtime-2.1",
    baseUrl: server.baseUrl,
    ...extra,
  });
  voices.push(voice);
  const events: RealtimeVoiceEvent[] = [];
  voice.on((event) => events.push(event));
  await voice.connect();
  return { voice, events, socket: server.sockets[0] as TestSocket };
}

const functionCall = (name: string, args: string, callId = "call_1") => ({
  id: `item_${callId}`,
  object: "realtime.item",
  type: "function_call",
  status: "completed",
  name,
  call_id: callId,
  arguments: args,
});

const done = (output: Json[], status = "completed", extra: Json = {}) => ({
  type: "response.done",
  event_id: "e9",
  response: { id: "resp_1", object: "realtime.response", status, output, ...extra },
});

describe("createOpenAiRealtimeVoice", () => {
  it("realtime voice runs an agent tool when the model emits a function call", async () => {
    const execute = vi.fn(async ({ city }: { city: string }) => `22 degrees in ${city}`);
    const weather = Tool.create({
      name: "get_weather",
      description: "Current weather of a city.",
      inputSchema: z.object({ city: z.string() }),
      handler: execute,
    });
    const { socket, events } = await connect(await serve(), { tools: [weather] });

    socket.sendJson({ type: "response.created", event_id: "e3", response: { id: "resp_1" } });
    socket.sendJson(done([functionCall("get_weather", '{"city":"Recife"}')]));

    await vi.waitFor(() => expect(ofType(socket, "response.create")).toHaveLength(1));
    expect(execute.mock.calls[0]?.[0]).toEqual({ city: "Recife" });
    expect(ofType(socket, "conversation.item.create")).toEqual([
      {
        type: "conversation.item.create",
        item: { type: "function_call_output", call_id: "call_1", output: "22 degrees in Recife" },
      },
    ]);
    expect(events).toContainEqual({
      type: "tool_result",
      callId: "call_1",
      name: "get_weather",
      output: "22 degrees in Recife",
      isError: false,
    });
  });

  it("opens the session with the key in the header and the tools as function tools", async () => {
    const server = await serve();
    const { socket } = await connect(server, {
      instructions: "Answer in one sentence.",
      voice: "marin",
      inputTranscription: { model: "gpt-4o-mini-transcribe", language: "pt" },
      tools: [
        {
          name: "ping",
          description: "Ping.",
          inputSchema: { type: "object", properties: {} },
          handler: () => "pong",
        },
      ],
    });

    expect(server.requests[0]?.url.pathname).toBe("/v1/realtime");
    expect(server.requests[0]?.url.searchParams.get("model")).toBe("gpt-realtime-2.1");
    expect(server.requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent(socket)[0]).toEqual({
      type: "session.update",
      session: {
        type: "realtime",
        output_modalities: ["audio"],
        instructions: "Answer in one sentence.",
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24000 },
            turn_detection: { type: "server_vad" },
            transcription: { model: "gpt-4o-mini-transcribe", language: "pt" },
          },
          output: { format: { type: "audio/pcm", rate: 24000 }, voice: "marin" },
        },
        tools: [
          {
            type: "function",
            name: "ping",
            description: "Ping.",
            parameters: { type: "object", properties: {} },
          },
        ],
        tool_choice: "auto",
      },
    });
  });

  it("sends audio as base64 and reports speech, transcripts and audio", async () => {
    const { voice, socket, events } = await connect(await serve());
    const pcm = Uint8Array.from([1, 2, 3, 4]);

    voice.send(pcm);
    socket.sendJson({
      type: "input_audio_buffer.speech_started",
      audio_start_ms: 0,
      item_id: "u1",
    });
    socket.sendJson({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "u1",
      transcript: "What time is it?\n",
    });
    socket.sendJson({
      type: "response.output_audio.delta",
      response_id: "resp_1",
      item_id: "a1",
      content_index: 0,
      delta: Buffer.from(pcm).toString("base64"),
    });
    socket.sendJson({
      type: "response.output_audio_transcript.done",
      item_id: "a1",
      transcript: "It is noon.",
    });
    socket.sendJson(done([]));

    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("response_done"));
    expect(ofType(socket, "input_audio_buffer.append")).toEqual([
      { type: "input_audio_buffer.append", audio: "AQIDBA==" },
    ]);
    expect(events).toEqual([
      { type: "speech_started" },
      { type: "input_transcript", text: "What time is it?" },
      { type: "audio", audio: pcm, itemId: "a1" },
      { type: "transcript", text: "It is noon." },
      { type: "response_done", status: "completed", toolCalls: 0 },
    ]);
  });

  it("answers a text, or the audio sent so far when turns are manual", async () => {
    const { voice, socket } = await connect(await serve(), { turnDetection: "manual" });

    voice.send(Uint8Array.from([0, 0]));
    voice.answer();
    await vi.waitFor(() => expect(ofType(socket, "response.create")).toHaveLength(1));
    expect(sent(socket).map((event) => event.type)).toEqual([
      "session.update",
      "input_audio_buffer.append",
      "input_audio_buffer.commit",
      "response.create",
    ]);
    const session = sent(socket)[0]?.session as { audio: { input: Json } };
    expect(session.audio.input.turn_detection).toBeNull();

    socket.sendJson(done([]));
    voice.answer("Say hi");
    await vi.waitFor(() =>
      expect(ofType(socket, "conversation.item.create")).toEqual([
        {
          type: "conversation.item.create",
          item: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "Say hi" }],
          },
        },
      ]),
    );
  });

  it("waits for the response in progress to end before asking for the next one", async () => {
    const { voice, socket } = await connect(await serve());

    socket.sendJson({ type: "response.created", response: { id: "resp_1" } });
    socket.sendJson({ type: "input_audio_buffer.speech_started", item_id: "u1" });
    await vi.waitFor(() => expect(socket.frames.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    voice.answer("And tomorrow?");
    await vi.waitFor(() => expect(ofType(socket, "conversation.item.create")).toHaveLength(1));
    expect(ofType(socket, "response.create")).toHaveLength(0);

    socket.sendJson(done([], "cancelled"));
    await vi.waitFor(() => expect(ofType(socket, "response.create")).toHaveLength(1));
  });

  it("asks again after a response the server had already started, and reports a refused one", async () => {
    const { voice, socket, events } = await connect(await serve());
    const refuse = (code: string) => {
      const request = ofType(socket, "response.create").at(-1);
      socket.sendJson({
        type: "error",
        error: { type: "invalid_request_error", code, message: "no", event_id: request?.event_id },
      });
    };

    voice.answer("One");
    await vi.waitFor(() => expect(ofType(socket, "response.create")).toHaveLength(1));
    refuse("conversation_already_has_active_response");
    socket.sendJson(done([], "completed"));
    await vi.waitFor(() => expect(ofType(socket, "response.create")).toHaveLength(2));
    refuse("invalid_value");

    await vi.waitFor(() => expect(events).toHaveLength(3));
    expect(
      events.map((event) => (event.type === "response_done" ? event.status : event.type)),
    ).toEqual(["completed", "error", "failed"]);
    voice.answer("Two");
    await vi.waitFor(() => expect(ofType(socket, "response.create")).toHaveLength(3));
  });

  it("interrupts the reply and cuts the item at what was played", async () => {
    const { voice, socket, events } = await connect(await serve());

    socket.sendJson({ type: "response.created", response: { id: "resp_1" } });
    socket.sendJson({
      type: "response.output_audio.delta",
      item_id: "a1",
      content_index: 0,
      delta: "AAA=",
    });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    voice.interrupt({ playedMs: 640 });

    await vi.waitFor(() => expect(ofType(socket, "conversation.item.truncate")).toHaveLength(1));
    expect(ofType(socket, "response.cancel")).toHaveLength(1);
    expect(ofType(socket, "conversation.item.truncate")[0]).toEqual({
      type: "conversation.item.truncate",
      item_id: "a1",
      content_index: 0,
      audio_end_ms: 640,
    });

    const [cancel] = ofType(socket, "response.cancel");
    const error = { type: "invalid_request_error", message: "none", event_id: cancel?.event_id };
    socket.sendJson({ type: "error", error });
    socket.sendJson(done([], "cancelled"));
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("response_done"));
    expect(events.map((event) => event.type)).toEqual(["audio", "response_done"]);
  });

  it("gives the model an unknown tool, malformed arguments and a tool that throws as results", async () => {
    const failing = {
      name: "fails",
      description: "Fails.",
      inputSchema: { type: "object" },
      handler: () => {
        throw new Error("no such order");
      },
    };
    const { socket, events } = await connect(await serve(), { tools: [failing] });

    socket.sendJson(
      done([
        functionCall("missing", "{}", "c1"),
        functionCall("fails", "{", "c2"),
        functionCall("fails", "{}", "c3"),
      ]),
    );

    await vi.waitFor(() => expect(ofType(socket, "response.create")).toHaveLength(1));
    const outputs = ofType(socket, "conversation.item.create").map(
      (event) => (event.item as { output: string }).output,
    );
    expect(outputs).toEqual([
      "Error: there is no tool named missing",
      "Error: the arguments are not a JSON object",
      "Error: no such order",
    ]);
    expect(events.filter((event) => event.type === "tool_result" && event.isError)).toHaveLength(3);
  });

  it("does not run the calls of a cancelled response", async () => {
    const handler = vi.fn(() => "x");
    const { socket, events } = await connect(await serve(), {
      tools: [{ name: "act", description: "Act.", inputSchema: { type: "object" }, handler }],
    });

    socket.sendJson(done([functionCall("act", "{}")], "cancelled"));

    await vi.waitFor(() =>
      expect(events).toEqual([{ type: "response_done", status: "cancelled", toolCalls: 0 }]),
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it("reports an error event and a failed response without the key", async () => {
    const { socket, events } = await connect(await serve());

    socket.sendJson({
      type: "error",
      event_id: "e4",
      error: { type: "invalid_request_error", code: "invalid_event", message: `bad ${KEY}` },
    });
    socket.sendJson(
      done([], "failed", {
        status_details: { type: "failed", error: { code: "rate_limit_exceeded", type: "tokens" } },
      }),
    );

    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("response_done"));
    const errors = events.flatMap((event) => (event.type === "error" ? [event.error] : []));
    expect(
      errors.map((error) => [error.operation, error.code, error.detail.provider_code]),
    ).toEqual([
      ["realtime", "upstream_error", "invalid_event"],
      ["realtime", "upstream_error", "rate_limit_exceeded"],
    ]);
    expect(JSON.stringify(errors.map((error) => error.detail))).not.toContain(KEY);
  });

  it("aborts a running tool and reports the end when the connection drops", async () => {
    let signal: AbortSignal | undefined;
    const slow = {
      name: "slow",
      description: "Slow.",
      inputSchema: { type: "object" },
      handler: (_input: Json, ctx?: { signal?: AbortSignal }) => {
        signal = ctx?.signal;
        return new Promise<string>(() => undefined);
      },
    };
    const { voice, socket, events } = await connect(await serve(), { tools: [slow] });

    socket.sendJson(done([functionCall("slow", "{}")]));
    await vi.waitFor(() => expect(signal).toBeDefined());
    socket.close(1011, "expired");

    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("closed"));
    expect(events.at(-1)).toEqual({ type: "closed", code: 1011, reason: "expired" });
    expect(signal?.aborted).toBe(true);
    expect(() => voice.send(Uint8Array.from([0, 0]))).toThrow(VoiceProviderFailure);
  });

  it("rejects connect on a refused handshake and on a refused session", async () => {
    const refusing = await startWebSocketServer(undefined, { rejectWithStatus: 401 });
    servers.push(refusing);
    const options = { apiKey: KEY, model: "gpt-realtime-2.1" };
    await expect(
      createOpenAiRealtimeVoice({ ...options, baseUrl: refusing.baseUrl }).connect(),
    ).rejects.toMatchObject({ operation: "realtime", code: "connect_failed" });

    const server = await startWebSocketServer((socket) => {
      socket.sendJson({ type: "session.created", session: { id: "sess_1" } });
      socket.onFrame(() =>
        socket.sendJson({
          type: "error",
          error: { type: "invalid_request_error", code: "invalid_value", message: "no such voice" },
        }),
      );
    });
    servers.push(server);
    await expect(
      createOpenAiRealtimeVoice({ ...options, baseUrl: server.baseUrl }).connect(),
    ).rejects.toMatchObject({
      code: "upstream_error",
      detail: { provider_code: "invalid_value", provider_message: "no such voice" },
    });
  });

  it("rejects connect when the server never opens the session", async () => {
    const server = await startWebSocketServer(() => undefined);
    servers.push(server);
    await expect(
      createOpenAiRealtimeVoice({
        apiKey: KEY,
        model: "gpt-realtime-2.1",
        baseUrl: server.baseUrl,
        connectTimeoutMs: 50,
      }).connect(),
    ).rejects.toMatchObject({ code: "timeout" });
  });
});
