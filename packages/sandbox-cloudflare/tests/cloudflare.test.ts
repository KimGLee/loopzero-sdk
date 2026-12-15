import type { Container, ContainerStartupOptions, ExecProcess } from "@cloudflare/workers-types";
import { createFakeSandboxHost, hostedSandboxConformanceCases } from "loopzero-sdk/testing";
import { describe, expect, it } from "vitest";
import { connectCloudflareSandbox } from "../src/index.js";
import { routeSandboxRequest, type SandboxContainer, serveSandbox } from "../src/worker.js";

type UsedContainer = Pick<
  Container,
  "running" | "start" | "destroy" | "setInactivityTimeout" | "exec"
>;

const TOKEN = "a-secret-of-the-test";

/** One container per name over directories of this computer, behind the package's own Worker half. */
function fakeCloudflare(start?: ContainerStartupOptions) {
  const host = createFakeSandboxHost();
  const running = new Map<string, Promise<string>>();
  const started: unknown[] = [];
  const containerOf = (name: string): UsedContainer => ({
    get running() {
      return running.has(name);
    },
    start(options) {
      started.push(options);
      running.set(name, host.create());
    },
    async destroy() {
      const id = await running.get(name);
      running.delete(name);
      if (id !== undefined) await host.destroy(id);
    },
    async setInactivityTimeout() {},
    async exec(argv, options) {
      const id = (await running.get(name)) ?? "";
      const [, , script = "", path] = argv;
      let kill: () => void = () => undefined;
      const killed = new Promise<"killed">((resolve) => {
        kill = () => resolve("killed");
      });
      const ran =
        path === undefined
          ? host.run(id, script, { cwd: options?.cwd ?? "/", env: options?.env, timeoutMs: 3_000 })
          : new Response(options?.stdin as unknown as ReadableStream)
              .arrayBuffer()
              .then((bytes) => host.write(id, path, new Uint8Array(bytes)))
              .then(() => ({ stdout: "", stderr: "", exitCode: 0 }));
      const result = Promise.race([ran, killed]);
      // As when a child of the killed shell keeps the pipe open: the output of a killed command never ends.
      const stream = (pick: "stdout" | "stderr") =>
        new ReadableStream({
          async start(controller) {
            const ended = await result;
            if (ended === "killed") return;
            controller.enqueue(new TextEncoder().encode(ended[pick]));
            controller.close();
          },
        });
      const process: Pick<ExecProcess, "stdout" | "stderr" | "exitCode" | "kill"> = {
        stdout: stream("stdout") as unknown as ExecProcess["stdout"],
        stderr: stream("stderr") as unknown as ExecProcess["stderr"],
        exitCode: result.then((ended) => (ended === "killed" ? 137 : ended.exitCode)),
        kill: () => kill(),
      };
      return process as ExecProcess;
    },
  });
  const worker = (request: Request): Promise<Response> =>
    routeSandboxRequest(request, {
      token: TOKEN,
      namespace: {
        getByName: (name) => ({
          fetch: (forwarded) =>
            serveSandbox(
              containerOf(name) as unknown as SandboxContainer<ContainerStartupOptions>,
              forwarded,
              { start },
            ),
        }),
      },
    });
  return { worker, containerOf, started };
}

const url = "https://sandbox.test";

describe("cloudflare sandbox", () => {
  const { worker, containerOf } = fakeCloudflare();
  const cases = hostedSandboxConformanceCases({
    connect: (options) =>
      connectCloudflareSandbox({ url, token: TOKEN, fetch: worker, ...options }),
    expire: (id) => containerOf(id).destroy(),
  });
  for (const { name, run } of cases) it(name, run);

  it("starts the container with the options of the Durable Object", async () => {
    const start = { enableInternet: false };
    const cloudflare = fakeCloudflare(start);
    const sandbox = await connectCloudflareSandbox({
      url,
      token: TOKEN,
      fetch: cloudflare.worker,
    });
    await sandbox.dispose();

    expect(cloudflare.started).toEqual([start]);
  });

  it("refuses a caller without the token before it reaches a container", async () => {
    const cloudflare = fakeCloudflare();

    await expect(
      connectCloudflareSandbox({ url, token: "wrong", fetch: cloudflare.worker }),
    ).rejects.toMatchObject({ status: 401 });
    expect(cloudflare.started).toEqual([]);
  });

  it("refuses to run a Worker that was given no token", async () => {
    const { namespace } = { namespace: { getByName: () => ({ fetch }) } };

    await expect(routeSandboxRequest(new Request(url), { namespace, token: "" })).rejects.toThrow(
      TypeError,
    );
  });

  it("answers 404 to a path that is not a sandbox", async () => {
    const answer = await worker(
      new Request(`${url}/sandboxes/a/b/c`, { headers: { authorization: `Bearer ${TOKEN}` } }),
    );

    expect(answer.status).toBe(404);
  });
});
