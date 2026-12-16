import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

import { mountSubscriptions, scanSubscriptions } from "../../src/subscription/server.js";
import { removeTempDirRobustSync } from "../helpers/temp-workspace.js";

// A descriptor is recognised by its shape, so the app file needs no import of the SDK.
const TICKER = `
const pass = { safeParse: (data) => ({ success: true, data }) };
export default {
  input: pass,
  output: pass,
  async *handler() {
    yield { n: 1 };
    yield { n: 2 };
  },
};
`;

it("serves a scanned subscription over Server-Sent Events from a Node server", async () => {
  const appDir = await mkdtemp(join(tmpdir(), "sub-mount-"));
  onTestFinished(() => removeTempDirRobustSync(appDir));
  await mkdir(join(appDir, "app", "subscriptions"), { recursive: true });
  await writeFile(join(appDir, "app", "subscriptions", "ticker.mjs"), TICKER);
  const { outFile, count } = await scanSubscriptions({ appDir });
  const mounted = await mountSubscriptions({ manifest: outFile, appDir });
  const server = createServer((req, res) => void mounted.handleSseRequest(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/api/subscriptions/ticker`);
    const body = await response.text();

    expect(count).toBe(1);
    expect(mounted.loaded).toEqual(["ticker"]);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(body).toContain('"n":1');
    expect(body).toContain('"n":2');
  } finally {
    server.close();
  }
});

it("asks for appDir when a manifest is given without it", async () => {
  const mounted = mountSubscriptions({ manifest: { version: 1, subscriptions: [] } });

  await expect(mounted).rejects.toMatchObject({ code: "subscription_app_dir_missing" });
});
