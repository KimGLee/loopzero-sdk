import { randomBytes } from "node:crypto";
import { ModalClient } from "modal";
import { describe, expect, it } from "vitest";
import { withEphemeralModalSandbox } from "../src/index.js";

// Runs against a real Modal account and costs money, so it runs only when MODAL_TOKEN_ID is set.
describe.skipIf(process.env.MODAL_TOKEN_ID === undefined)("ephemeral sandbox on Modal", () => {
  it("writes and reads 5 MB of binary data, then leaves no sandbox behind", async () => {
    const client = new ModalClient();
    const data = randomBytes(5 * 1024 * 1024);
    try {
      const { sandboxId, bytes } = await withEphemeralModalSandbox(
        {
          app: "loopzero-sandbox-modal-tests",
          image: { from: "python:3.12-slim" },
          lifetimeMs: 600_000,
        },
        async (sandbox) => {
          await sandbox.uploadFile("/tmp/data.bin", data);
          return {
            sandboxId: sandbox.sandboxId,
            bytes: await sandbox.readFileBytes("/tmp/data.bin"),
          };
        },
        { client },
      );

      expect(Buffer.from(bytes).equals(data)).toBe(true);
      const ended = await client.sandboxes.fromId(sandboxId);
      expect(await ended.poll()).not.toBeNull();
    } finally {
      client.close();
    }
  }, 300_000);
});
