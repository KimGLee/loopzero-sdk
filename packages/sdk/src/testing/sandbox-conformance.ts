import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import type { HostedSandboxOptions } from "../sandbox/hosted-sandbox.js";
import type { SandboxBackend } from "../sandbox/types.js";

/** One named check of the hosted sandbox contract. */
export interface HostedSandboxConformanceCase {
  /** Stable name, e.g. `"reconnects to an existing sandbox by id"`. */
  readonly name: string;
  /** Resolves when the backend obeys the rule; throws otherwise. */
  run(): Promise<void>;
}

/** How the suite reaches the provider, real or fake. */
export interface HostedSandboxFactory {
  /** Connects the way a host does. The suite disposes of what it connects to. */
  connect(
    options?: Pick<HostedSandboxOptions, "sandboxId" | "reattach" | "envs" | "timeoutMs">,
  ): Promise<SandboxBackend>;
  /** Ends a sandbox behind the backend's back, as the provider does when its time is up. */
  expire(sandboxId: string): Promise<void>;
}

type Check = (factory: HostedSandboxFactory) => Promise<void>;

function idOf(sandbox: SandboxBackend): string {
  ok(sandbox.sandboxId, "a hosted sandbox has an id");
  return sandbox.sandboxId;
}

async function refusal(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return (error as { code?: unknown }).code;
  }
  return "nothing was thrown";
}

const CHECKS: Readonly<Record<string, Check>> = {
  "runs a command with its directory, environment, output and exit code": async (factory) => {
    const sandbox = await factory.connect({ envs: { GREETING: "hello" } });
    const ran = await sandbox.execute('printf "$GREETING"; echo oops >&2; exit 3');
    deepStrictEqual(ran, { stdout: "hello", stderr: "oops\n", exitCode: 3, timedOut: false });
  },
  "reports a command that runs out of time": async (factory) => {
    const sandbox = await factory.connect();
    const ran = await sandbox.execute("sleep 20", { timeoutMs: 1_000 });
    deepStrictEqual([ran.exitCode, ran.timedOut], [124, true]);
  },
  "writes a file in a directory that does not exist yet": async (factory) => {
    const sandbox = await factory.connect();
    await sandbox.uploadFile("made/for/it/note.txt", Buffer.from("línea\n"));
    strictEqual((await sandbox.execute("cat made/for/it/note.txt")).stdout, "línea\n");
  },
  "reconnects to an existing sandbox by id": async (factory) => {
    const first = await factory.connect();
    await first.uploadFile("kept.txt", "kept");
    const second = await factory.connect({ sandboxId: idOf(first), reattach: "required" });
    deepStrictEqual(await second.start?.(), { outcome: "connected", sandboxId: idOf(first) });
    strictEqual((await second.execute("cat kept.txt")).stdout, "kept");
  },
  "refuses a missing sandbox when reattaching is required": async (factory) => {
    const gone = await factory.connect();
    await factory.expire(idOf(gone));
    const connect = () => factory.connect({ sandboxId: idOf(gone), reattach: "required" });
    strictEqual(await refusal(connect), "sandbox_reattach_failed");
  },
  "replaces a missing sandbox otherwise": async (factory) => {
    const gone = await factory.connect();
    await factory.expire(idOf(gone));
    const fresh = await factory.connect({ sandboxId: idOf(gone) });
    strictEqual((await fresh.start?.())?.outcome, "created");
    ok(idOf(fresh) !== idOf(gone), "the new sandbox has an id of its own");
  },
  "restart keeps the sandbox, and fails when it is gone": async (factory) => {
    const sandbox = await factory.connect();
    const id = idOf(sandbox);
    deepStrictEqual(await sandbox.restart?.(), { outcome: "connected", sandboxId: id });
    await factory.expire(id);
    strictEqual(await refusal(async () => sandbox.restart?.()), "sandbox_not_available");
    strictEqual(await refusal(() => sandbox.execute("true")), "sandbox_not_available");
  },
  "reset starts again without the old files": async (factory) => {
    const sandbox = await factory.connect();
    const before = idOf(sandbox);
    await sandbox.uploadFile("old.txt", "old");
    strictEqual((await sandbox.reset?.())?.outcome, "created");
    ok(idOf(sandbox) !== before, "reset changes the id");
    ok((await sandbox.execute("cat old.txt")).exitCode !== 0, "the old file is gone");
  },
  "dispose is fine with a sandbox already gone": async (factory) => {
    const sandbox = await factory.connect();
    await factory.expire(idOf(sandbox));
    await sandbox.dispose();
  },
};

/**
 * The checks every hosted sandbox backend passes, for the test runner of your choice. They run real
 * shell commands, so a fake has to run them too: see {@link createFakeSandboxHost}.
 *
 * ```ts
 * for (const { name, run } of hostedSandboxConformanceCases(factory)) it(name, run);
 * ```
 */
export function hostedSandboxConformanceCases(
  factory: HostedSandboxFactory,
): HostedSandboxConformanceCase[] {
  return Object.entries(CHECKS).map(([name, check]) => ({
    name,
    run: async () => {
      const opened: SandboxBackend[] = [];
      const connect: HostedSandboxFactory["connect"] = async (options) => {
        const sandbox = await factory.connect(options);
        opened.push(sandbox);
        return sandbox;
      };
      try {
        await check({ connect, expire: (id) => factory.expire(id) });
      } finally {
        await Promise.all(opened.map((sandbox) => sandbox.dispose()));
      }
    },
  }));
}
