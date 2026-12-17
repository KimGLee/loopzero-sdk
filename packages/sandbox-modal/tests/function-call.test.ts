import {
  type Function_,
  type FunctionCall,
  type FunctionService,
  type ModalClient,
  RemoteError,
  TimeoutError,
} from "modal";
import { describe, expect, it } from "vitest";
import { callModalFunction, ModalCallError } from "../src/index.js";

/**
 * A published Modal Function, with the types `modal` declares. `answer` decides what `get` does;
 * it gets the `timeoutMs` that was asked for.
 */
function fakeFunctions(answer: (timeoutMs: number | undefined) => Promise<unknown>) {
  const spawned: { app: string; name: string; args: unknown[] }[] = [];
  let cancels = 0;
  const functions: Pick<FunctionService, "fromName"> = {
    async fromName(app, name) {
      const fn: Pick<Function_, "spawn"> = {
        async spawn(args = []) {
          spawned.push({ app, name, args });
          const call: Pick<FunctionCall, "get" | "cancel"> = {
            get: (params) => answer(params?.timeoutMs),
            async cancel() {
              cancels += 1;
            },
          };
          return call as FunctionCall;
        },
      };
      return fn as Function_;
    },
  };
  const client = { functions } as unknown as ModalClient;
  return { client, spawned, cancels: () => cancels };
}

const parseFilm = (raw: unknown): { film: string } => {
  if (typeof raw === "object" && raw !== null && "film" in raw && typeof raw.film === "string") {
    return { film: raw.film };
  }
  throw new Error("no film in the answer");
};

describe("callModalFunction", () => {
  it("spawns the function with the input and returns the parsed answer", async () => {
    let askedTimeout: number | undefined;
    const modal = fakeFunctions(async (timeoutMs) => {
      askedTimeout = timeoutMs;
      return { film: "film.mp4", extra: true };
    });

    const result = await callModalFunction({
      client: modal.client,
      app: "studio",
      fn: "make_film",
      input: { brief: "b" },
      timeoutMs: 60_000,
      parse: parseFilm,
    });

    expect(result).toEqual({ film: "film.mp4" });
    expect(modal.spawned).toEqual([{ app: "studio", name: "make_film", args: [{ brief: "b" }] }]);
    expect(askedTimeout).toBe(60_000);
    expect(modal.cancels()).toBe(0);
  });

  it("turns an answer that does not parse into a typed error", async () => {
    const modal = fakeFunctions(async () => ({ video: 1 }));

    const calling = callModalFunction({
      client: modal.client,
      app: "studio",
      fn: "make_film",
      input: {},
      timeoutMs: 1_000,
      parse: parseFilm,
    });

    await expect(calling).rejects.toBeInstanceOf(ModalCallError);
    await expect(calling).rejects.toMatchObject({
      code: "modal_call_invalid_response",
      cause: { message: "no film in the answer" },
    });
  });

  it("cancels the call past its deadline and says it timed out", async () => {
    const modal = fakeFunctions(async () => Promise.reject(new TimeoutError("timed out")));

    const calling = callModalFunction({
      client: modal.client,
      app: "studio",
      fn: "make_film",
      input: {},
      timeoutMs: 5,
      parse: parseFilm,
    });

    await expect(calling).rejects.toMatchObject({ code: "modal_call_timeout" });
    expect(modal.cancels()).toBe(1);
  });

  it("reports a failure of the function itself as a failed call", async () => {
    const modal = fakeFunctions(async () => Promise.reject(new RemoteError("ValueError: no kit")));

    const calling = callModalFunction({
      client: modal.client,
      app: "studio",
      fn: "make_film",
      input: {},
      timeoutMs: 1_000,
      parse: parseFilm,
    });

    await expect(calling).rejects.toMatchObject({
      code: "modal_call_failed",
      cause: { message: "ValueError: no kit" },
    });
  });

  it("cancels the call on abort and rejects with the abort reason", async () => {
    const controller = new AbortController();
    const modal = fakeFunctions(() => {
      controller.abort(new Error("job cancelled"));
      return new Promise(() => {});
    });

    const calling = callModalFunction({
      client: modal.client,
      app: "studio",
      fn: "make_film",
      input: {},
      timeoutMs: 60_000,
      parse: parseFilm,
      signal: controller.signal,
    });

    await expect(calling).rejects.toThrow("job cancelled");
    expect(modal.cancels()).toBe(1);
  });
});
