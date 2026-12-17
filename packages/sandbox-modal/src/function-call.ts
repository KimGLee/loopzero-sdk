/** A call to a Function already published on Modal (`modal deploy`), by app and name. */

import { LoopZeroAgentError } from "loopzero-sdk/errors";
import type { ModalClientLike, ModalFunctionCallLike } from "./modal-client.js";

type ModalCallErrorCode =
  | "modal_call_failed"
  | "modal_call_timeout"
  | "modal_call_invalid_response";

/**
 * A call to a Modal Function did not give a usable answer. `code` says why: the function failed
 * (`modal_call_failed`), the deadline passed (`modal_call_timeout`), or `parse` refused the answer
 * (`modal_call_invalid_response`). The underlying error is the `cause`.
 */
export class ModalCallError extends LoopZeroAgentError {
  override readonly name = "ModalCallError";
  override readonly code: ModalCallErrorCode;
  constructor(code: ModalCallErrorCode, message: string, options: { cause?: unknown } = {}) {
    // not retryable here: whether a second call helps depends on the function, so the caller decides
    super(message, { code, isRetryable: false, cause: options.cause });
    this.code = code;
  }
}

/** Options of {@link callModalFunction}. */
export interface CallModalFunctionOptions<I, O> {
  /** A `ModalClient` that is already authenticated. */
  readonly client: ModalClientLike;
  /** The name the app was deployed under. */
  readonly app: string;
  /** The Function's name in that app. */
  readonly fn: string;
  /** Passed as the Function's one argument. */
  readonly input: I;
  /** How long to wait for the answer. Past it, the call is cancelled. */
  readonly timeoutMs: number;
  /** Checks the answer and gives it its type; throwing refuses it. */
  readonly parse: (raw: unknown) => O;
  /** Aborting it cancels the call and rejects with the signal's reason. */
  readonly signal?: AbortSignal;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function isTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "FunctionTimeoutError")
  );
}

/** Waits for `call` or for `signal`; on abort or timeout the call is cancelled first. */
async function answerOf(
  call: ModalFunctionCallLike,
  {
    app,
    fn,
    timeoutMs,
    signal,
  }: Pick<CallModalFunctionOptions<unknown, unknown>, "app" | "fn" | "timeoutMs" | "signal">,
): Promise<unknown> {
  let onAbort = (): void => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      call.cancel().then(
        () => reject(signal?.reason),
        (error: unknown) =>
          reject(
            new ModalCallError(
              "modal_call_failed",
              `${app}.${fn} could not be cancelled after the abort: ${messageOf(error)}`,
              { cause: error },
            ),
          ),
      );
    };
  });
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([call.get({ timeoutMs }), aborted]);
  } catch (error) {
    if (signal?.aborted) return await aborted;
    if (!isTimeout(error)) {
      throw new ModalCallError("modal_call_failed", `${app}.${fn} failed: ${messageOf(error)}`, {
        cause: error,
      });
    }
    await call.cancel();
    throw new ModalCallError(
      "modal_call_timeout",
      `${app}.${fn} gave no answer within ${timeoutMs} ms`,
      { cause: error },
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Spawns a published Modal Function with `input`, waits up to `timeoutMs` and returns the answer
 * `parse` accepts. The call is cancelled on abort and past the deadline. Throws
 * {@link ModalCallError} for a failed call, a timeout or an answer `parse` refuses.
 */
export async function callModalFunction<I, O>(options: CallModalFunctionOptions<I, O>): Promise<O> {
  const { client, app, fn, input, parse, signal } = options;
  signal?.throwIfAborted();
  const fnRef = await client.functions.fromName(app, fn);
  const call = await fnRef.spawn([input]);
  const raw = await answerOf(call, options);
  try {
    return parse(raw);
  } catch (error) {
    throw new ModalCallError(
      "modal_call_invalid_response",
      `${app}.${fn} answered in an unexpected shape: ${messageOf(error)}`,
      { cause: error },
    );
  }
}
