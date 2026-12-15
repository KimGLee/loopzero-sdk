/**
 * `loopzero-sandbox-cloudflare/worker`: the half that runs on Cloudflare. A Worker checks the token
 * and picks the Durable Object; the Durable Object owns the container and runs the commands.
 */

import { type ExecAnswer, type ExecFailure, type ExecRequest, SANDBOX_ROUTE } from "./protocol.js";

/** A process of a container, as `@cloudflare/workers-types` declares it. */
export interface SandboxProcess {
  readonly stdout: ReadableStream | null;
  readonly stderr: ReadableStream | null;
  readonly exitCode: Promise<number>;
  kill(signal?: number): void;
}

/** What {@link serveSandbox} uses of `this.ctx.container`. */
export interface SandboxContainer<StartOptions = unknown> {
  readonly running: boolean;
  start(options?: StartOptions): void;
  destroy(): Promise<void>;
  setInactivityTimeout(durationMs: number): Promise<void>;
  exec(
    command: string[],
    options?: { cwd?: string; env?: Record<string, string>; stdin?: ReadableStream },
  ): Promise<SandboxProcess>;
}

/** Options of {@link serveSandbox}. */
export interface ServeSandboxOptions<StartOptions> {
  /** What `container.start` takes: the image, the entrypoint, `enableInternet`. */
  readonly start?: StartOptions;
  /** How long the container stays up after the last request. Omitted, Cloudflare's default. */
  readonly idleMs?: number;
}

/** Options of {@link routeSandboxRequest}. */
export interface RouteSandboxOptions {
  /** The Durable Object namespace whose class calls {@link serveSandbox}. */
  readonly namespace: {
    getByName(name: string): { fetch(request: Request): Promise<Response> };
  };
  /** The secret the host sends. Keep it in a Worker secret. */
  readonly token: string;
}

const KILL = 9;
/** Kept of each output stream. What comes after is read and dropped. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
/** How long a killed command's output may take to end, when a child of it still holds the pipe. */
const DRAIN_MS = 1_000;
const HEARTBEAT_MS = 15_000;

async function digest(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/** Compares digests whole, so the time taken says nothing about the token. */
async function isAuthorized(request: Request, token: string): Promise<boolean> {
  const [sent, expected] = await Promise.all([
    digest(request.headers.get("authorization") ?? ""),
    digest(`Bearer ${token}`),
  ]);
  return expected.reduce((difference, byte, i) => difference | (byte ^ (sent[i] ?? 0)), 0) === 0;
}

/** Call it from the Worker's `fetch`: 401 without the token, else the sandbox's own answer. */
export async function routeSandboxRequest(
  request: Request,
  { namespace, token }: RouteSandboxOptions,
): Promise<Response> {
  if (!token) throw new TypeError("routeSandboxRequest needs a token");
  if (!(await isAuthorized(request, token))) return new Response(null, { status: 401 });
  const sandboxId = SANDBOX_ROUTE.exec(new URL(request.url).pathname)?.[1];
  if (sandboxId === undefined) return new Response(null, { status: 404 });
  return await namespace.getByName(sandboxId).fetch(request);
}

/** Reads a stream to its end, or to `stop`. Returns what it has either way. */
function collect(stream: ReadableStream | null) {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const reader = (stream as ReadableStream<Uint8Array<ArrayBuffer>> | null)?.getReader();
  const read = async (): Promise<void> => {
    for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
      const kept = next.value.subarray(0, MAX_OUTPUT_BYTES - size);
      size += kept.length;
      if (kept.length > 0) chunks.push(kept);
    }
  };
  return {
    ended: read(),
    stop: () => void reader?.cancel().catch(() => undefined),
    text: async () => await new Blob(chunks).text(),
  };
}

async function run(container: SandboxContainer<never>, request: ExecRequest): Promise<ExecAnswer> {
  const { command, cwd, env, timeoutMs } = request;
  const process = await container.exec(["sh", "-c", command], { cwd, env: { ...env } });
  const stdout = collect(process.stdout);
  const stderr = collect(process.stderr);
  let timedOut = false;
  let drain: ReturnType<typeof setTimeout> | undefined;
  const limit = setTimeout(() => {
    timedOut = true;
    process.kill(KILL);
    drain = setTimeout(() => {
      stdout.stop();
      stderr.stop();
    }, DRAIN_MS);
  }, timeoutMs);
  try {
    const [exitCode] = await Promise.all([process.exitCode, stdout.ended, stderr.ended]);
    return { stdout: await stdout.text(), stderr: await stderr.text(), exitCode, timedOut };
  } finally {
    clearTimeout(limit);
    clearTimeout(drain);
  }
}

/**
 * Answers at once and sends a space now and then until the command ends, so no proxy or client on
 * the way takes a long command for a dead connection.
 */
function execResponse(answer: Promise<ExecAnswer>): Response {
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval>;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const beat = () => controller.enqueue(encoder.encode(" "));
      beat();
      heartbeat = setInterval(beat, HEARTBEAT_MS);
      const result: ExecAnswer | ExecFailure = await answer.catch((error: unknown) => ({
        error: error instanceof Error ? error.message : String(error),
      }));
      clearInterval(heartbeat);
      controller.enqueue(encoder.encode(JSON.stringify(result)));
      controller.close();
    },
    cancel() {
      clearInterval(heartbeat);
    },
  });
  return new Response(body, { headers: { "content-type": "application/json" } });
}

async function writeFile(container: SandboxContainer<never>, request: Request): Promise<Response> {
  const path = new URL(request.url).searchParams.get("path");
  if (path === null || !path.startsWith("/")) return new Response(null, { status: 400 });
  const process = await container.exec(
    ["sh", "-c", 'mkdir -p "$(dirname "$0")" && cat > "$0"', path],
    { stdin: request.body ?? new Blob([]).stream() },
  );
  const stderr = collect(process.stderr);
  const stdout = collect(process.stdout);
  const [exitCode] = await Promise.all([process.exitCode, stderr.ended, stdout.ended]);
  return exitCode === 0
    ? new Response(null, { status: 204 })
    : new Response(await stderr.text(), { status: 422 });
}

/**
 * Call it from the `fetch` of the Durable Object that owns the container. `PUT` starts the
 * container; every other request gets a 404 while it is not running.
 */
export async function serveSandbox<StartOptions>(
  container: SandboxContainer<StartOptions>,
  request: Request,
  options: ServeSandboxOptions<StartOptions> = {},
): Promise<Response> {
  const action = SANDBOX_ROUTE.exec(new URL(request.url).pathname)?.[2] ?? "";
  if (action === "" && request.method === "PUT") {
    if (!container.running) container.start(options.start);
    if (options.idleMs !== undefined) await container.setInactivityTimeout(options.idleMs);
    return new Response(null, { status: 201 });
  }
  if (!container.running) return new Response(null, { status: 404 });
  switch (`${request.method} ${action}`) {
    case "GET ":
      return new Response(null, { status: 204 });
    case "DELETE ":
      await container.destroy();
      return new Response(null, { status: 204 });
    case "POST /exec":
      return execResponse(run(container, (await request.json()) as ExecRequest));
    case "PUT /file":
      return await writeFile(container, request);
    default:
      return new Response(null, { status: 405 });
  }
}
