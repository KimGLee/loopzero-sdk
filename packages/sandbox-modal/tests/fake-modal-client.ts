import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import {
  type App,
  type AppService,
  type ContainerProcess,
  type Image,
  type ImageService,
  type ModalClient,
  NotFoundError,
  type Sandbox,
  type SandboxCreateParams,
  type SandboxExecParams,
  SandboxFilesystemFileTooLargeError,
  type SandboxService,
  type Secret,
  type SecretService,
  type Volume,
  type VolumeService,
} from "modal";

/** What this package uses of a `modal` Sandbox, with the types `modal` declares. */
type UsedSandbox = Pick<Sandbox, "sandboxId" | "poll"> & {
  exec(command: string[], params?: SandboxExecParams): Promise<ContainerProcess<string>>;
  terminate(): Promise<void>;
  readonly filesystem: Pick<Sandbox["filesystem"], "writeBytes" | "readBytes">;
};

/** One `sandboxes.create` call as the fake saw it. */
export interface CreateCall {
  readonly appName: string;
  /** The registry tag, then every Dockerfile command, in order. */
  readonly imageLayers: readonly string[];
  readonly params: SandboxCreateParams;
}

function imageOf(layers: readonly string[]): Image {
  const image: Pick<Image, "dockerfileCommands"> & { layers: readonly string[] } = {
    layers,
    dockerfileCommands: (commands) => imageOf([...layers, ...commands]),
  };
  return image as unknown as Image;
}

function textStream(stream: Readable | null): ContainerProcess<string>["stdout"] {
  const bytes = Readable.toWeb(stream ?? Readable.from([])) as ReadableStream<Uint8Array>;
  return bytes.pipeThrough(
    new TextDecoderStream(),
  ) as unknown as ContainerProcess<string>["stdout"];
}

function processOf(child: ChildProcess): ContainerProcess<string> {
  const exited = new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => resolve(code ?? (signal === null ? 1 : 137)));
  });
  const process: Pick<ContainerProcess<string>, "stdout" | "stderr" | "wait"> = {
    stdout: textStream(child.stdout),
    stderr: textStream(child.stderr),
    wait: () => exited,
  };
  return process as ContainerProcess<string>;
}

/**
 * Modal's client over directories of this computer. Commands run in a real shell and their output
 * streams as it is printed, so a test sees lines while the command runs. A sandbox's paths live
 * under its own directory, except that a command can reach this computer's `/tmp`, which is where
 * the driver keeps the pid of a streaming command.
 */
export function fakeModalClient(options: { readLimitBytes?: number } = {}) {
  const roots = new Map<string, string>();
  const created: CreateCall[] = [];
  const terminated: string[] = [];
  let minted = 0;

  const rootOf = (sandboxId: string): string => {
    const root = roots.get(sandboxId);
    if (root === undefined) throw new Error("Sandbox has already shut down");
    return root;
  };
  const handle = (sandboxId: string): Sandbox => {
    const sandbox: UsedSandbox = {
      sandboxId,
      poll: async () => (roots.has(sandboxId) ? null : 0),
      async exec(command, params) {
        const cwd = join(rootOf(sandboxId), params?.workdir ?? "/");
        await mkdir(cwd, { recursive: true });
        const [program = "sh", ...args] = command;
        const child = spawn(program, args, {
          cwd,
          env: { PATH: process.env.PATH ?? "", ...params?.env },
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });
        return processOf(child);
      },
      async terminate() {
        terminated.push(sandboxId);
        const root = roots.get(sandboxId);
        roots.delete(sandboxId);
        if (root !== undefined) await rm(root, { recursive: true, force: true });
      },
      filesystem: {
        async writeBytes(data, path) {
          const target = join(rootOf(sandboxId), path);
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, data instanceof ArrayBuffer ? new Uint8Array(data) : data);
        },
        async readBytes(path) {
          const bytes = new Uint8Array(await readFile(join(rootOf(sandboxId), path)));
          const limit = options.readLimitBytes;
          if (limit !== undefined && bytes.byteLength > limit) {
            throw new SandboxFilesystemFileTooLargeError(`${path} exceeds the read size limit`);
          }
          return bytes;
        },
      },
    };
    return sandbox as unknown as Sandbox;
  };

  const apps: Pick<AppService, "fromName"> = {
    fromName: async (name) => ({ appId: `ap-${name}`, name }) as unknown as App,
  };
  const images: Pick<ImageService, "fromRegistry"> = {
    fromRegistry: (tag) => imageOf([tag]),
  };
  const secrets: Pick<SecretService, "fromName"> = {
    fromName: async (name) => ({ name }) as unknown as Secret,
  };
  const volumes: Pick<VolumeService, "fromName"> = {
    fromName: async (name) => ({ name, volumeId: `vo-${name}` }) as unknown as Volume,
  };
  const sandboxes: Pick<SandboxService, "create" | "fromId"> = {
    async create(app, image, params = {}) {
      minted += 1;
      const sandboxId = `sb-${String(minted)}`;
      roots.set(sandboxId, await mkdtemp(join(tmpdir(), "fake-modal-")));
      const { layers } = image as unknown as { layers: readonly string[] };
      created.push({ appName: app.name ?? "", imageLayers: layers, params });
      return handle(sandboxId);
    },
    async fromId(sandboxId) {
      if (!sandboxId.startsWith("sb-")) throw new NotFoundError(`Sandbox ${sandboxId} not found`);
      return handle(sandboxId);
    },
  };

  const client = { apps, images, secrets, volumes, sandboxes } as unknown as ModalClient;
  return {
    client,
    created,
    terminated,
    isRunning: (sandboxId: string) => roots.has(sandboxId),
  };
}
