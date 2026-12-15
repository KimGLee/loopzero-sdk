/**
 * Inngest's development server, from its GitHub release and checked against the digest published
 * there. The `inngest-cli` package is not used: its install script downloads the same file without a
 * check, in every install of this repository.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const VERSION = "1.56.0";

const SHA256: Readonly<Record<string, string>> = {
  darwin_amd64: "7fe171bcd36310729b9b8c1374757fc241153e6c60c837a8721d0f95b40ceb3d",
  darwin_arm64: "61ec4aa9d9a4130825758bf2075a03bd6483e298ee2b3ab6a00e216dccd54885",
  linux_amd64: "bde83ae0b7120899fd8b72bebe69d4aa2a90167e89a1e2d99bdf0e0fc9d7d64b",
  linux_arm64: "38eac564edfbe0354376cc864ac79df32ce31c131467488a276a1916282620c9",
};

const CACHE = fileURLToPath(new URL("../node_modules/.cache/inngest", import.meta.url));

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** The path of the binary, downloaded the first time. */
export async function devServerBinary(): Promise<string> {
  const target = `${process.platform}_${process.arch === "x64" ? "amd64" : process.arch}`;
  const expected = SHA256[target];
  if (expected === undefined) throw new Error(`no Inngest development server for ${target}`);
  const binary = join(CACHE, `inngest-${VERSION}`);
  if (await exists(binary)) return binary;

  const file = `inngest_${VERSION}_${target}.tar.gz`;
  const url = `https://github.com/inngest/inngest/releases/download/v${VERSION}/${file}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(archive).digest("hex");
  if (digest !== expected) throw new Error(`${url} has digest ${digest}, expected ${expected}`);

  await mkdir(CACHE, { recursive: true });
  const work = await mkdtemp(join(CACHE, "download-"));
  await writeFile(join(work, file), archive);
  await promisify(execFile)("tar", ["-xzf", file, "inngest"], { cwd: work });
  await rename(join(work, "inngest"), binary);
  await rm(work, { recursive: true });
  return binary;
}
