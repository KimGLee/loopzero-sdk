/**
 * A Modal Sandbox that lives for one job: created from an image declared in TypeScript, handed to
 * the job, and terminated when the job ends, fails or is aborted.
 */

import type { HostedSandbox, SandboxNetworkPolicy } from "loopzero-sdk/sandbox";
import type {
  ModalClientLike,
  ModalImageLike,
  ModalSandbox,
  ModalSandboxCreateParams,
} from "./modal-client.js";
import { connectModalSandbox } from "./modal-sandbox.js";

/** The image of an ephemeral sandbox: a registry image plus Dockerfile lines. */
export interface ModalImageSpec {
  /** A registry image, such as `python:3.12-slim-bookworm`. */
  readonly from: string;
  /** Dockerfile lines (`RUN`, `ENV`...). Modal builds them as one layer and caches it. */
  readonly commands?: readonly string[];
}

/**
 * Where the sandbox may connect. `blocked` (the default) allows nothing, `allowDomains` only the
 * domains listed (a `*.` prefix matches subdomains), and `open` everything.
 */
export type ModalNetwork = "blocked" | "open" | { readonly allowDomains: readonly string[] };

/** What {@link withEphemeralModalSandbox} creates. */
export interface EphemeralModalSpec {
  /** The Modal app the sandbox belongs to; created when missing. */
  readonly app: string;
  readonly image: ModalImageSpec;
  /** CPU cores reserved. */
  readonly cpu?: number;
  /** Memory reserved, in MiB. */
  readonly memoryMiB?: number;
  /** A GPU such as `T4` or `A100-80GB:2`, or a list in order of preference. Absent, no GPU. */
  readonly gpu?: string | readonly string[];
  /**
   * The longest the sandbox may live, in milliseconds. Required because Modal's default is
   * 5 minutes. It is also what ends the sandbox if this process dies before terminating it.
   */
  readonly lifetimeMs: number;
  /** How long the sandbox may sit idle before Modal ends it. */
  readonly idleTimeoutMs?: number;
  /** Where commands run and relative paths resolve. */
  readonly workdir?: string;
  /** Environment of every command. */
  readonly env?: Readonly<Record<string, string>>;
  /** Names of Modal Secrets, injected as environment variables. */
  readonly secrets?: readonly string[];
  /** Mount path to the name of an existing Modal Volume. */
  readonly volumes?: Readonly<Record<string, { readonly name: string }>>;
  /** Default `blocked`. */
  readonly network?: ModalNetwork;
}

/** How {@link withEphemeralModalSandbox} runs. */
export interface EphemeralRunOptions {
  /** A `ModalClient` that is already authenticated. */
  readonly client: ModalClientLike;
  /** Aborting it terminates the sandbox at once and rejects with the signal's reason. */
  readonly signal?: AbortSignal;
  /**
   * Holds `key` from before the sandbox is created until after it is terminated, so jobs that
   * share state (a login kept on a volume, say) run one at a time. Pass a lock that spans
   * processes, such as a PostgreSQL advisory lock, when more than one process runs jobs.
   */
  readonly lock?: {
    acquire(key: string): Promise<{ release(): Promise<void> }>;
    readonly key: string;
  };
}

function assertSpec(spec: EphemeralModalSpec): void {
  if (!Number.isFinite(spec.lifetimeMs) || spec.lifetimeMs <= 0) {
    throw new RangeError(
      `lifetimeMs must be a positive number of milliseconds, got ${spec.lifetimeMs}`,
    );
  }
  const { network } = spec;
  if (typeof network === "object" && network.allowDomains.length === 0) {
    throw new RangeError('network.allowDomains is empty: use "blocked" to allow no domain');
  }
}

function imageOf(client: ModalClientLike, { from, commands = [] }: ModalImageSpec): ModalImageLike {
  const base = client.images.fromRegistry(from);
  return commands.length === 0 ? base : base.dockerfileCommands([...commands]);
}

function networkOf(network: ModalNetwork = "blocked"): {
  params: ModalSandboxCreateParams;
  policy: SandboxNetworkPolicy;
} {
  if (network === "blocked") return { params: { blockNetwork: true }, policy: { mode: "none" } };
  if (network === "open") return { params: {}, policy: { mode: "unrestricted" } };
  const allow = [...network.allowDomains];
  return { params: { outboundDomainAllowlist: allow }, policy: { mode: "allowlist", allow } };
}

/** Modal's options for `spec`, with only the keys it sets. */
async function createParamsOf(
  client: ModalClientLike,
  spec: EphemeralModalSpec,
): Promise<ModalSandboxCreateParams> {
  const { secrets = [], volumes = {}, gpu, env } = spec;
  const mounted = await Promise.all(
    Object.entries(volumes).map(async ([path, { name }]) => [
      path,
      await client.volumes.fromName(name),
    ]),
  );
  const params: ModalSandboxCreateParams = {
    timeoutMs: spec.lifetimeMs,
    idleTimeoutMs: spec.idleTimeoutMs,
    cpu: spec.cpu,
    memoryMiB: spec.memoryMiB,
    gpu: typeof gpu === "string" || gpu === undefined ? gpu : [...gpu],
    workdir: spec.workdir,
    env: env === undefined ? undefined : { ...env },
    secrets:
      secrets.length === 0
        ? undefined
        : await Promise.all(secrets.map((name) => client.secrets.fromName(name))),
    volumes: mounted.length === 0 ? undefined : Object.fromEntries(mounted),
    ...networkOf(spec.network).params,
  };
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined));
}

/** `run(sandbox)`, cut short when `signal` aborts; the sandbox is terminated either way. */
async function runToEnd<T>(
  sandbox: HostedSandbox<ModalSandbox>,
  run: (sandbox: HostedSandbox<ModalSandbox>) => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  let terminating: Promise<void> | undefined;
  const terminate = (): Promise<void> => {
    terminating ??= sandbox.dispose();
    return terminating;
  };
  let onAbort = (): void => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      // Awaited below, after the race; this keeps the rejection from counting as unhandled first.
      terminate().catch(() => {});
      reject(signal?.reason);
    };
  });
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    signal?.throwIfAborted();
    return await Promise.race([run(sandbox), aborted]);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await terminate();
  }
}

/**
 * Creates a Modal Sandbox from `spec`, passes it to `run` and always terminates it: when `run`
 * resolves, when it throws, and at once when `options.signal` aborts. Resolves with what `run`
 * resolved with.
 */
export async function withEphemeralModalSandbox<T>(
  spec: EphemeralModalSpec,
  run: (sandbox: HostedSandbox<ModalSandbox>) => Promise<T>,
  options: EphemeralRunOptions,
): Promise<T> {
  const { client, signal, lock } = options;
  assertSpec(spec);
  signal?.throwIfAborted();
  const held = lock === undefined ? undefined : await lock.acquire(lock.key);
  try {
    signal?.throwIfAborted();
    const app = await client.apps.fromName(spec.app, { createIfMissing: true });
    const image = imageOf(client, spec.image);
    const params = await createParamsOf(client, spec);
    const sandbox = await connectModalSandbox({
      create: () => client.sandboxes.create(app, image, params),
      fromId: (sandboxId) => client.sandboxes.fromId(sandboxId),
      networkPolicy: networkOf(spec.network).policy,
      ...(spec.workdir === undefined ? {} : { workDir: spec.workdir }),
    });
    return await runToEnd(sandbox, run, signal);
  } finally {
    await held?.release();
  }
}
