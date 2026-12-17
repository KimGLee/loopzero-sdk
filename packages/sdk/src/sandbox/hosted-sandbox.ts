/**
 * HostedSandbox: a {@link SandboxBackend} over a sandbox that runs on a provider's machines.
 *
 * Creating, reattaching by id, restarting and replacing are the same for every provider and live
 * here. What differs is the {@link HostedSandboxDriver}, a few calls over the provider's SDK.
 *
 * @public
 */

import { posix } from "node:path";

import { LineSplitter } from "./line-splitter.js";
import {
  type ExecuteResult,
  SandboxBackend,
  type SandboxConfig,
  SandboxFileTooLargeError,
  type SandboxNetworkPolicy,
  SandboxNotAvailableError,
  SandboxNotSupportedError,
  SandboxReattachError,
  type SandboxStartResult,
} from "./types.js";

/** Where and how long a command runs. */
export interface HostedCommandOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
}

/** What a driver answers for a command that ran, whatever its exit code. */
export interface HostedCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  /**
   * `true` when the provider says the command ran out of time. A provider that only kills the
   * command may leave it out: an exit by signal at or after the limit counts as out of time.
   */
  readonly timedOut?: boolean;
}

/** What {@link HostedSandboxDriver.runStreaming} takes on top of {@link HostedCommandOptions}. */
export interface HostedStreamingOptions extends HostedCommandOptions {
  /** Each piece of stdout as it arrives, in order. */
  onStdout(chunk: string): void;
  /** Aborting it stops the command; the driver then answers with the output so far. */
  readonly signal?: AbortSignal;
}

/** The default `maxBytes` of {@link HostedSandbox.readFileBytes}: 512 MiB. */
const DEFAULT_MAX_READ_BYTES = 512 * 1024 * 1024;

/** One provider's calls. `Instance` is the provider's own sandbox object. */
export interface HostedSandboxDriver<Instance> {
  /** The provider's name, for error messages. */
  readonly provider: string;
  create(): Promise<Instance>;
  /** The sandbox with that id, ready to run commands. Fails with an error `isGone` knows when there is none. */
  find(sandboxId: string): Promise<Instance>;
  idOf(instance: Instance): string;
  run(
    instance: Instance,
    command: string,
    options: HostedCommandOptions,
  ): Promise<HostedCommandResult>;
  /** Writes a file at an absolute path, creating its directories. */
  write(instance: Instance, path: string, content: Uint8Array): Promise<void>;
  /**
   * Optional: the bytes of the file at an absolute path. Without it,
   * {@link HostedSandbox.readFileBytes} throws {@link SandboxNotSupportedError}.
   */
  read?(instance: Instance, path: string): Promise<Uint8Array>;
  /**
   * Optional: runs a command and hands over its stdout while it runs. Without it,
   * {@link HostedSandbox} has no `executeStreaming`.
   */
  runStreaming?(
    instance: Instance,
    command: string,
    options: HostedStreamingOptions,
  ): Promise<HostedCommandResult>;
  destroy(instance: Instance): Promise<void>;
  /** Whether an error means the sandbox no longer exists, as opposed to a failure worth reporting. */
  isGone(error: unknown): boolean;
}

/** Options that decide which sandbox {@link HostedSandbox.connect} drives. */
export interface HostedSandboxOptions extends SandboxConfig {
  /** A sandbox to reattach to. Omitted, a new one is created. */
  sandboxId?: string;
  /**
   * What to do when `sandboxId` no longer exists. `best-effort` (the default) creates a new one, so
   * the agent keeps working without the old files; `required` throws {@link SandboxReattachError}
   * and creates nothing.
   */
  reattach?: "best-effort" | "required";
  /** Environment for every command. */
  envs?: Record<string, string>;
  /** The egress policy the sandbox was created with; exposed as `networkPolicy`. */
  networkPolicy?: SandboxNetworkPolicy;
}

/** The part of a driver that creates, finds and replaces a sandbox. */
export type HostedLifecycleDriver<Instance> = Pick<
  HostedSandboxDriver<Instance>,
  "provider" | "create" | "find" | "idOf" | "destroy" | "isGone"
>;

/** Holds the sandbox in use and swaps it. Shared by {@link HostedSandbox} and the E2B backend. */
export class HostedLifecycle<Instance> {
  private constructor(
    private readonly driver: HostedLifecycleDriver<Instance>,
    private instance: Instance,
    readonly started: SandboxStartResult,
  ) {}

  /** The first sandbox: reattached when asked and found, else created or refused. */
  static async open<Instance>(
    driver: HostedLifecycleDriver<Instance>,
    { sandboxId, reattach }: Pick<HostedSandboxOptions, "sandboxId" | "reattach">,
  ): Promise<HostedLifecycle<Instance>> {
    const found = sandboxId === undefined ? undefined : await findLive(driver, sandboxId);
    if (found === undefined && sandboxId !== undefined && reattach === "required") {
      throw new SandboxReattachError(sandboxId, `${driver.provider} has no sandbox with that id`);
    }
    const instance = found ?? (await driver.create());
    const outcome = found === undefined ? "created" : "connected";
    return new HostedLifecycle(driver, instance, { outcome, sandboxId: driver.idOf(instance) });
  }

  get current(): Instance {
    return this.instance;
  }

  get sandboxId(): string {
    return this.driver.idOf(this.instance);
  }

  /** The same sandbox again, or {@link SandboxNotAvailableError} when it is gone. */
  async restart(): Promise<SandboxStartResult> {
    const { sandboxId, driver } = this;
    const found = await findLive(driver, sandboxId);
    if (found === undefined) {
      throw new SandboxNotAvailableError(
        `${driver.provider} sandbox is not available: ${sandboxId} not found`,
      );
    }
    this.instance = found;
    return { outcome: "connected", sandboxId: this.sandboxId };
  }

  /** Destroys the sandbox in use (one already gone is fine) and creates a new one. */
  async reset(): Promise<SandboxStartResult> {
    await this.destroy();
    this.instance = await this.driver.create();
    return { outcome: "created", sandboxId: this.sandboxId };
  }

  async destroy(): Promise<void> {
    try {
      await this.driver.destroy(this.instance);
    } catch (error) {
      if (!this.driver.isGone(error)) throw error;
    }
  }
}

async function findLive<Instance>(
  driver: HostedLifecycleDriver<Instance>,
  sandboxId: string,
): Promise<Instance | undefined> {
  try {
    return await driver.find(sandboxId);
  } catch (error) {
    if (driver.isGone(error)) return undefined;
    throw error;
  }
}

/** The shell's exit code for a process a signal ended starts here. */
const SIGNAL_EXIT = 128;

/** Sandbox backend that runs commands in a provider's sandbox. */
export class HostedSandbox<Instance = unknown> extends SandboxBackend {
  declare readonly networkPolicy?: SandboxNetworkPolicy;
  private readonly envs: Readonly<Record<string, string>>;
  override start = async (): Promise<SandboxStartResult> => this.lifecycle.started;
  override restart = (): Promise<SandboxStartResult> => this.lifecycle.restart();
  override reset = (): Promise<SandboxStartResult> => this.lifecycle.reset();

  private constructor(
    private readonly driver: HostedSandboxDriver<Instance>,
    private readonly lifecycle: HostedLifecycle<Instance>,
    options: HostedSandboxOptions,
  ) {
    super(options);
    this.envs = options.envs ?? {};
    if (options.networkPolicy) this.networkPolicy = options.networkPolicy;
    const { runStreaming } = driver;
    if (runStreaming !== undefined) {
      this.executeStreaming = (command, opts) =>
        this.streamed(
          (options) => runStreaming.call(driver, this.instance, command, options),
          opts,
        );
    }
  }

  /** Creates a sandbox, or reattaches to `options.sandboxId`. */
  static async connect<Instance>(
    driver: HostedSandboxDriver<Instance>,
    options: HostedSandboxOptions = {},
  ): Promise<HostedSandbox<Instance>> {
    return new HostedSandbox(driver, await HostedLifecycle.open(driver, options), options);
  }

  override get sandboxId(): string {
    return this.lifecycle.sandboxId;
  }

  /** The provider's own object for the sandbox in use, for what this interface does not cover. */
  get instance(): Instance {
    return this.lifecycle.current;
  }

  async execute(command: string, opts?: { timeoutMs?: number }): Promise<ExecuteResult> {
    return this.ran(opts?.timeoutMs, (options) => this.driver.run(this.instance, command, options));
  }

  /** `executeStreaming` when the driver can stream; see {@link SandboxBackend.executeStreaming}. */
  private async streamed(
    run: (options: HostedStreamingOptions) => Promise<HostedCommandResult>,
    opts?: { timeoutMs?: number; onStdoutLine?: (line: string) => void; signal?: AbortSignal },
  ): Promise<ExecuteResult> {
    const signal = opts?.signal;
    if (signal?.aborted) return { stdout: "", stderr: "aborted", exitCode: 130, timedOut: false };
    const onLine = opts?.onStdoutLine;
    const lines = onLine === undefined ? undefined : new LineSplitter(onLine);
    const result = await this.ran(opts?.timeoutMs, (options) =>
      run({
        ...options,
        onStdout: (chunk) => lines?.push(chunk),
        ...(signal === undefined ? {} : { signal }),
      }),
    );
    lines?.end();
    if (!signal?.aborted) return result;
    return { ...result, exitCode: result.exitCode === 0 ? 130 : result.exitCode, timedOut: false };
  }

  /**
   * The bytes of a file in the sandbox; a relative `path` is read from `workDir`. Throws
   * {@link SandboxNotSupportedError} when the provider's driver cannot read files, and
   * {@link SandboxFileTooLargeError} when the file is larger than `maxBytes` (default 512 MiB).
   */
  async readFileBytes(path: string, opts?: { maxBytes?: number }): Promise<Uint8Array> {
    const { read } = this.driver;
    if (read === undefined) {
      throw new SandboxNotSupportedError(
        `${this.driver.provider} sandbox cannot read files as bytes`,
      );
    }
    const target = posix.resolve(this.config.workDir ?? "/tmp", path);
    const maxBytes = opts?.maxBytes ?? DEFAULT_MAX_READ_BYTES;
    const bytes = await this.orNotAvailable(read.call(this.driver, this.instance, target));
    if (bytes.byteLength > maxBytes) {
      throw new SandboxFileTooLargeError(target, maxBytes, bytes.byteLength);
    }
    return bytes;
  }

  /** Runs one command through the driver and turns its answer into an {@link ExecuteResult}. */
  private async ran(
    timeoutMs: number | undefined,
    call: (options: HostedCommandOptions) => Promise<HostedCommandResult>,
  ): Promise<ExecuteResult> {
    const limitMs = timeoutMs ?? this.config.timeoutMs ?? 30_000;
    const startedAt = performance.now();
    const ran = await this.orNotAvailable(
      call({ cwd: this.config.workDir ?? "/tmp", env: this.envs, timeoutMs: limitMs }),
    );
    const killedLate = ran.exitCode > SIGNAL_EXIT && performance.now() - startedAt >= limitMs;
    const timedOut = ran.timedOut ?? killedLate;
    return {
      stdout: this.truncateOutput(ran.stdout),
      stderr: this.truncateOutput(ran.stderr),
      exitCode: timedOut ? 124 : ran.exitCode,
      timedOut,
    };
  }

  async uploadFile(path: string, content: string | Buffer): Promise<void> {
    const target = posix.resolve(this.config.workDir ?? "/tmp", path);
    const bytes = typeof content === "string" ? Buffer.from(content) : content;
    await this.orNotAvailable(this.driver.write(this.instance, target, bytes));
  }

  /** Destroys the sandbox. To come back to it later, keep its `sandboxId` and do not call this. */
  override async dispose(): Promise<void> {
    await this.lifecycle.destroy();
  }

  private async orNotAvailable<T>(call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (error) {
      if (!this.driver.isGone(error)) throw error;
      throw new SandboxNotAvailableError(
        `${this.driver.provider} sandbox is not available: ${this.sandboxId} is gone`,
      );
    }
  }
}
