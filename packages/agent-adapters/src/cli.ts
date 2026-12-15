/**
 * `loopzero-agent-adapters/cli`: run the Claude Code and Codex command line tools installed on this
 * machine, each with the login its user gave it.
 */

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopZeroAgentError } from "loopzero-sdk";

const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const KILL_GRACE_MS = 2_000;
const STDERR_TAIL_CHARS = 2_000;

/** Why a run gave no answer. */
export type CliAgentErrorCode =
  | "cli_agent_not_started"
  | "cli_agent_failed"
  | "cli_agent_timed_out"
  | "cli_agent_invalid_output";

/** A command line agent did not start, failed, ran out of time or answered in the wrong format. */
export class CliAgentError extends LoopZeroAgentError {
  override readonly name: string = "CliAgentError";
  /** The exit code of the process, when it ended by itself. */
  readonly exitCode?: number;

  constructor(
    message: string,
    details: { code: CliAgentErrorCode; exitCode?: number; cause?: unknown },
  ) {
    super(message, { code: details.code, cause: details.cause });
    if (details.exitCode !== undefined) this.exitCode = details.exitCode;
  }
}

/** What both tools take. */
export interface CliAgentOptions {
  /** Sent on stdin, so it does not show in the process list. */
  readonly prompt: string;
  readonly cwd: string;
  /**
   * The whole environment of the process: nothing is inherited. It needs `PATH`, and what the tool
   * finds its login with: `HOME`, `CLAUDE_CODE_OAUTH_TOKEN` or `CODEX_HOME`.
   */
  readonly env: Readonly<Record<string, string>>;
  /** Omitted, `claude` or `codex`, looked up on the `PATH` of `env`. */
  readonly command?: string;
  readonly model?: string;
  /** A JSON Schema. The answer then arrives parsed in `output`. */
  readonly schema?: Readonly<Record<string, unknown>>;
  /** Added after the arguments this function sets. */
  readonly args?: readonly string[];
  /** Stops the tool and every process it started. The run rejects with the reason of the signal. */
  readonly signal?: AbortSignal;
  /** Default 30 minutes. */
  readonly timeoutMs?: number;
}

/** Options of {@link runClaudeCode}. */
export interface ClaudeCodeOptions extends CliAgentOptions {
  /** Tools Claude may use. Any other that would ask for permission is refused: nobody is there. */
  readonly allowedTools?: readonly string[];
}

/** Options of {@link runCodex}. */
export interface CodexOptions extends CliAgentOptions {
  /**
   * What the commands Codex runs may write. Default `read-only`. The first two need Linux user
   * namespaces, which a container usually lacks. `danger-full-access` turns the sandbox off: use it
   * only where the container itself is the limit.
   */
  readonly sandbox?: "read-only" | "workspace-write" | "danger-full-access";
}

/** The answer of a command line agent. */
export interface CliAgentAnswer {
  readonly text: string;
  /** The parsed answer, when a `schema` was given. Not checked against it here. */
  readonly output?: unknown;
}

interface Exit {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderrTail: string;
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, signal);
  } catch {
    // Already gone.
  }
}

function runProcess(command: string, args: string[], options: CliAgentOptions): Promise<Exit> {
  const { prompt, cwd, env, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    // Its own process group, so stopping it also stops the commands it started.
    const child = spawn(command, args, { cwd, env, detached: process.platform !== "win32" });
    let stdout = "";
    let stderrTail = "";
    let stopped: { reason: unknown } | undefined;
    const stop = (reason: unknown) => {
      if (stopped || child.pid === undefined) return;
      const { pid } = child;
      stopped = { reason };
      signalGroup(pid, "SIGTERM");
      setTimeout(() => signalGroup(pid, "SIGKILL"), KILL_GRACE_MS).unref();
    };
    const onAbort = () => stop(signal?.reason);
    const timer = setTimeout(() => {
      const message = `${command} was stopped after ${timeoutMs} ms`;
      stop(new CliAgentError(message, { code: "cli_agent_timed_out" }));
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_CHARS);
    });
    // A tool that exits before reading its prompt breaks the pipe. Its exit says why.
    child.stdin.on("error", () => {});
    child.on("error", (cause) => {
      settle();
      const message = `${command} could not be started: ${cause.message}`;
      reject(new CliAgentError(message, { code: "cli_agent_not_started", cause }));
    });
    child.on("close", (code) => {
      settle();
      if (stopped) reject(stopped.reason);
      else resolve({ exitCode: code ?? -1, stdout, stderrTail: stderrTail.trim() });
    });
    child.stdin.end(prompt);
  });
}

function failed(name: string, why: string, exitCode: number): CliAgentError {
  const reason = why || `exit code ${exitCode}`;
  return new CliAgentError(`${name} failed: ${reason}`, { code: "cli_agent_failed", exitCode });
}

/** Claude Code refuses a schema that names its dialect, as the ones Zod writes do. */
function schemaText({ $schema: _, ...schema }: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(schema);
}

function parseJson(name: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new CliAgentError(`${name} did not answer with JSON: ${text.slice(0, 200)}`, {
      code: "cli_agent_invalid_output",
      cause,
    });
  }
}

/** The fields read from `claude -p --output-format json`. */
interface ClaudeResult {
  readonly is_error: boolean;
  readonly result?: string;
  readonly errors?: readonly string[];
  readonly structured_output?: unknown;
}

function claudeResultOf({ exitCode, stdout, stderrTail }: Exit): ClaudeResult {
  if (exitCode !== 0 && stdout.trim() === "") throw failed("Claude Code", stderrTail, exitCode);
  const answer = parseJson("Claude Code", stdout) as ClaudeResult;
  if (exitCode === 0 && !answer.is_error) return answer;
  const why = answer.result ?? answer.errors?.join("\n") ?? stderrTail;
  throw failed("Claude Code", why, exitCode);
}

/**
 * Runs `claude -p` once and returns its answer. The settings and MCP servers of the user and of the
 * checkout are not loaded, so a repository cannot change what the run may do.
 */
export async function runClaudeCode(options: ClaudeCodeOptions): Promise<CliAgentAnswer> {
  const { command = "claude", model, schema, allowedTools = [], args = [] } = options;
  const exit = await runProcess(
    command,
    [
      "--print",
      ...["--output-format", "json", "--no-session-persistence"],
      ...["--setting-sources", "", "--strict-mcp-config"],
      ...["--permission-mode", "dontAsk"],
      ...(allowedTools.length > 0 ? ["--allowedTools", allowedTools.join(",")] : []),
      ...(model === undefined ? [] : ["--model", model]),
      ...(schema === undefined ? [] : ["--json-schema", schemaText(schema)]),
      ...args,
    ],
    options,
  );
  const answer = claudeResultOf(exit);
  const text = answer.result ?? "";
  if (schema === undefined) return { text };
  if (answer.structured_output === undefined) {
    throw new CliAgentError(`Claude Code gave no structured output: ${text.slice(0, 200)}`, {
      code: "cli_agent_invalid_output",
    });
  }
  return { text, output: answer.structured_output };
}

/** Runs `codex exec` once and returns its last message. The `config.toml` of the user is not loaded. */
export async function runCodex(options: CodexOptions): Promise<CliAgentAnswer> {
  const { command = "codex", model, schema, sandbox = "read-only", args = [] } = options;
  const dir = await mkdtemp(join(tmpdir(), "loopzero-codex-"));
  try {
    const answerFile = join(dir, "answer.txt");
    const schemaFile = join(dir, "schema.json");
    if (schema !== undefined) await writeFile(schemaFile, schemaText(schema));
    const exit = await runProcess(
      command,
      [
        "exec",
        ...["--ephemeral", "--ignore-user-config", "--skip-git-repo-check"],
        ...["--sandbox", sandbox, "--output-last-message", answerFile],
        ...(model === undefined ? [] : ["--model", model]),
        ...(schema === undefined ? [] : ["--output-schema", schemaFile]),
        ...args,
        "-",
      ],
      options,
    );
    if (exit.exitCode !== 0) throw failed("Codex", exit.stderrTail, exit.exitCode);
    const text = await readFile(answerFile, "utf8");
    return schema === undefined ? { text } : { text, output: parseJson("Codex", text) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
