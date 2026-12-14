import { SandboxNotAvailableError } from "loopzero-sdk/sandbox";
import { describe, expect, it } from "vitest";
import { createRestartSandboxTool } from "../src/restart-sandbox.js";

type Start = { outcome: "created" | "connected"; sandboxId: string };

async function call(tool: ReturnType<typeof createRestartSandboxTool>): Promise<unknown> {
  return JSON.parse(String(await tool.handler({}, {} as never)));
}

describe("restart_sandbox tool", () => {
  it("restart tool replaces the sandbox when restart reports it gone", async () => {
    const resets: string[] = [];
    const tool = createRestartSandboxTool({
      sandbox: {
        restart: async (): Promise<Start> => {
          throw new SandboxNotAvailableError("e2b sandbox is not available: sbx-1 not found");
        },
        reset: async (): Promise<Start> => {
          resets.push("reset");
          return { outcome: "created", sandboxId: "sbx-2" };
        },
      },
    });

    const result = await call(tool);

    expect(resets).toEqual(["reset"]);
    expect(result).toMatchObject({
      ok: true,
      outcome: "created",
      sandboxId: "sbx-2",
      replaced: true,
    });
  });

  it("keeps the sandbox when restart reconnects to it", async () => {
    const tool = createRestartSandboxTool({
      sandbox: {
        restart: async (): Promise<Start> => ({ outcome: "connected", sandboxId: "sbx-1" }),
        reset: async (): Promise<Start> => {
          throw new Error("reset must not run");
        },
      },
    });

    expect(await call(tool)).toMatchObject({
      ok: true,
      outcome: "connected",
      sandboxId: "sbx-1",
      replaced: false,
    });
  });

  it("says so when the sandbox cannot restart", async () => {
    const tool = createRestartSandboxTool({ sandbox: {} });

    expect(await call(tool)).toMatchObject({ ok: false, error: "restart_unsupported" });
  });
});
