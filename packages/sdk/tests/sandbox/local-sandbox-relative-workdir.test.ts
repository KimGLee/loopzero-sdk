import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, it } from "vitest";

import { LocalSandbox } from "../../src/sandbox/local-sandbox.js";

/*
 * A relative workDir names one directory, resolved once against the process's working directory.
 * The commands already run inside it, so the default glob search must not resolve it a second time
 * from there.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("finds a file written under a relative workDir when glob gets no cwd", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loopzero-sandbox-relative-"));
  dirs.push(dir);
  const box = new LocalSandbox({ workDir: relative(process.cwd(), dir) });
  await box.writeFile("out.txt", "data");

  const found = await box.glob("*.txt");

  expect(found).toEqual([join(dir, "out.txt")]);
});
