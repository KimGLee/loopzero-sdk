import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

let scratch: string;
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

it("ends by showing how to give an agent the Google Workspace server", async () => {
  scratch = mkdtempSync(join(tmpdir(), "lz-gworkspace-"));
  symlinkSync("/bin/true", join(scratch, "npx"));
  const credentials = join(scratch, "client.json");
  const installed = {
    client_id: "test",
    client_secret: "dummy",
    redirect_uris: ["http://localhost"],
  };
  writeFileSync(credentials, JSON.stringify({ installed }));
  vi.stubEnv("HOME", scratch);
  vi.stubEnv("PATH", `${scratch}:${process.env.PATH ?? ""}`);
  vi.stubEnv("NO_COLOR", "1");
  let printed = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    printed += String(chunk);
    return true;
  });
  vi.resetModules();
  const { runGworkspaceSetup } = await import("../../src/setup/gworkspace.js");

  expect(await runGworkspaceSetup({ credentialsPath: credentials })).toBe(0);

  expect(printed).toContain(
    'mcpServers: { "google-workspace": { command: "npx", args: ["-y", "google-workspace-mcp@^2.3.0", "serve"] } }',
  );
  expect(printed).not.toContain("loopzero-skills-google-workspace");
});
