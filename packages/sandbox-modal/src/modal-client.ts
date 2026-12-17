/**
 * What this package uses of `modal`'s `ModalClient`. A `new ModalClient()` fits it; the package
 * never builds one and never reads a token, so authentication stays with the caller.
 */

/** What this package uses of a running command of `modal`. */
export interface ModalProcess {
  readonly stdout: AsyncIterable<string>;
  readonly stderr: AsyncIterable<string>;
  wait(): Promise<number>;
}

/** What this package uses of the `Sandbox` of `modal`. */
export interface ModalSandbox {
  readonly sandboxId: string;
  readonly filesystem: {
    writeBytes(data: Uint8Array, path: string): Promise<void>;
    readBytes(path: string): Promise<Uint8Array>;
  };
  poll(): Promise<number | null>;
  exec(
    command: string[],
    params: { workdir: string; env: Record<string, string>; timeoutMs: number },
  ): Promise<ModalProcess>;
  terminate(): Promise<void>;
}

/** What this package uses of a `modal` Image. */
export interface ModalImageLike {
  dockerfileCommands(commands: string[]): ModalImageLike;
}

/** The options this package passes to `client.sandboxes.create()`; a subset of Modal's. */
export interface ModalSandboxCreateParams {
  timeoutMs?: number;
  idleTimeoutMs?: number;
  cpu?: number;
  memoryMiB?: number;
  gpu?: string | string[];
  workdir?: string;
  env?: Record<string, string>;
  secrets?: unknown[];
  volumes?: Record<string, unknown>;
  blockNetwork?: boolean;
  outboundDomainAllowlist?: string[];
}

/** What this package uses of a `modal` FunctionCall. */
export interface ModalFunctionCallLike {
  get(params?: { timeoutMs?: number }): Promise<unknown>;
  cancel(): Promise<void>;
}

/** What this package uses of `modal`'s `ModalClient`. */
export interface ModalClientLike {
  readonly apps: {
    fromName(name: string, params?: { createIfMissing?: boolean }): Promise<unknown>;
  };
  readonly images: { fromRegistry(tag: string): ModalImageLike };
  readonly secrets: { fromName(name: string): Promise<unknown> };
  readonly volumes: { fromName(name: string): Promise<unknown> };
  readonly sandboxes: {
    create(
      app: unknown,
      image: ModalImageLike,
      params?: ModalSandboxCreateParams,
    ): Promise<ModalSandbox>;
    fromId(sandboxId: string): Promise<ModalSandbox>;
  };
  readonly functions: {
    fromName(
      appName: string,
      name: string,
    ): Promise<{ spawn(args?: unknown[]): Promise<ModalFunctionCallLike> }>;
  };
}
