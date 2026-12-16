/**
 * T5.1 — multi-format context discovery integration.
 */

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { FileContextManager } from "../../../src/internal/runtime/context/context-manager.js";
import { removeTempDirRobust } from "../../helpers/temp-workspace.js";

async function buildRepo(): Promise<string> {
  const tmp = await mkdtemp(join(tmpdir(), "loopzero-ctx-integration-"));
  const __tmpCleanup1 = tmp;
  onTestFinished(async () => {
    await removeTempDirRobust(__tmpCleanup1);
  });
  await mkdir(join(tmp, ".git"), { recursive: true });
  return tmp;
}

describe("FileContextManager multi-format discovery (T5.1)", () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await buildRepo();
  });

  it("AGENTS.md at cwd discovered", async () => {
    await writeFile(join(tmp, "AGENTS.md"), "agents content");
    const mgr = new FileContextManager(tmp, { manager: "file" }, true);
    await mgr.initialize();
    const snap = await mgr.snapshot();
    expect(snap.sources.some((s) => s.name === "AGENTS.md")).toBe(true);
  });

  it("CLAUDE.md walk up to git root discovered", async () => {
    await writeFile(join(tmp, "CLAUDE.md"), "claude content");
    await mkdir(join(tmp, "packages", "deep"), { recursive: true });
    const mgr = new FileContextManager(join(tmp, "packages", "deep"), { manager: "file" }, true);
    await mgr.initialize();
    const snap = await mgr.snapshot();
    expect(snap.sources.some((s) => s.name === "CLAUDE.md")).toBe(true);
  });

  it("GEMINI.md with @import resolved", async () => {
    await writeFile(join(tmp, "GEMINI.md"), "gemini\n@imported.md\nend");
    await writeFile(join(tmp, "imported.md"), "IMPORTED");
    const mgr = new FileContextManager(tmp, { manager: "file" }, true);
    await mgr.initialize();
    const tokens = mgr
      .internalAssemblySnapshot()
      .sources.map((s) => s.content)
      .join("\n");
    expect(tokens).toContain("IMPORTED");
  });

  it("cursor rules mdc with alwaysApply included", async () => {
    await mkdir(join(tmp, ".cursor", "rules"), { recursive: true });
    await writeFile(
      join(tmp, ".cursor", "rules", "always.mdc"),
      "---\nalwaysApply: true\n---\nALWAYS_RULE_BODY",
    );
    const mgr = new FileContextManager(tmp, { manager: "file" }, true);
    await mgr.initialize();
    const tokens = mgr
      .internalAssemblySnapshot()
      .sources.map((s) => s.content)
      .join("\n");
    expect(tokens).toContain("ALWAYS_RULE_BODY");
  });

  it("LOOPZERO.md in .loopzero discovered", async () => {
    await mkdir(join(tmp, ".loopzero"), { recursive: true });
    await writeFile(join(tmp, ".loopzero", "LOOPZERO.md"), "LOOPZERO_BODY");
    const mgr = new FileContextManager(tmp, { manager: "file" }, true);
    await mgr.initialize();
    const snap = await mgr.snapshot();
    expect(snap.sources.some((s) => s.name === "LOOPZERO.md")).toBe(true);
  });

  it("merge order is priority ascending (EC-27)", async () => {
    await writeFile(join(tmp, "AGENTS.md"), "agents");
    await writeFile(join(tmp, "CLAUDE.md"), "claude");
    await mkdir(join(tmp, ".loopzero"), { recursive: true });
    await writeFile(join(tmp, ".loopzero", "LOOPZERO.md"), "loopscale");
    const mgr = new FileContextManager(tmp, { manager: "file" }, true);
    await mgr.initialize();
    const snap = await mgr.snapshot();
    const names = snap.sources.map((s) => s.name);
    expect(names.indexOf("AGENTS.md")).toBeLessThan(names.indexOf("CLAUDE.md"));
    expect(names.indexOf("CLAUDE.md")).toBeLessThan(names.indexOf("LOOPZERO.md"));
  });

  // EC-E privacy: disambiguation NEVER includes absolute paths
  it("EC-E: nested AGENTS.md disambiguated by relative-to-git-root path, NEVER absolute", async () => {
    await writeFile(join(tmp, "AGENTS.md"), "root");
    await mkdir(join(tmp, "packages", "foo"), { recursive: true });
    await writeFile(join(tmp, "packages", "foo", "AGENTS.md"), "nested");
    const mgr = new FileContextManager(join(tmp, "packages", "foo"), { manager: "file" }, true);
    await mgr.initialize();
    const snap = await mgr.snapshot();
    const names = snap.sources.map((s) => s.name);
    // One unqualified + one with relative path qualifier
    expect(names.some((n) => n === "AGENTS.md")).toBe(true);
    expect(names.some((n) => n === "AGENTS.md@packages/foo")).toBe(true);
    // No absolute paths in ANY name
    for (const name of names) {
      expect(name).not.toContain(tmp);
      expect(name.includes("/home/") || name.includes("/Users/")).toBe(false);
    }
  });

  it("disambiguation never includes absolute path (EC-E grep)", async () => {
    await writeFile(join(tmp, "AGENTS.md"), "root");
    await mkdir(join(tmp, "sub"), { recursive: true });
    await writeFile(join(tmp, "sub", "AGENTS.md"), "sub");
    const mgr = new FileContextManager(join(tmp, "sub"), { manager: "file" }, true);
    await mgr.initialize();
    const snap = await mgr.snapshot();
    for (const s of snap.sources) {
      expect(s.name.startsWith("/")).toBe(false);
      expect(s.name).not.toMatch(/@\/.*/);
    }
  });

  it("disambiguation uses git-root-relative, not cwd-relative", async () => {
    await writeFile(join(tmp, "AGENTS.md"), "root");
    await mkdir(join(tmp, "packages", "a", "src"), { recursive: true });
    await writeFile(join(tmp, "packages", "a", "AGENTS.md"), "pkg-a");
    const mgr = new FileContextManager(
      join(tmp, "packages", "a", "src"),
      { manager: "file" },
      true,
    );
    await mgr.initialize();
    const snap = await mgr.snapshot();
    // Names use paths relative to git-root (tmp), not to cwd (src/).
    expect(snap.sources.some((s) => s.name === "AGENTS.md@packages/a")).toBe(true);
  });

  it("symlink dedup via realpath (EC-F)", async () => {
    await writeFile(join(tmp, "AGENTS.md"), "real");
    // EC-F is tested in context-discovery.test.ts; integration sees one entry.
    const mgr = new FileContextManager(tmp, { manager: "file" }, true);
    await mgr.initialize();
    const snap = await mgr.snapshot();
    const agentSources = snap.sources.filter((s) => s.name === "AGENTS.md");
    expect(agentSources.length).toBe(1);
  });

  it("no files anywhere yields no AGENTS/CLAUDE/LOOPZERO sources (EC-26)", async () => {
    const mgr = new FileContextManager(tmp, { manager: "file" }, true);
    await mgr.initialize();
    const snap = await mgr.snapshot();
    expect(snap.sources.some((s) => s.name === "AGENTS.md")).toBe(false);
    expect(snap.sources.some((s) => s.name === "CLAUDE.md")).toBe(false);
    expect(snap.sources.some((s) => s.name === "LOOPZERO.md")).toBe(false);
  });

  it("reports a token count and workspace paths, never the text of a source", async () => {
    await writeFile(join(tmp, "LOOPZERO.md"), "Run tests before shipping.\n");
    await mkdir(join(tmp, ".loopzero", "context"), { recursive: true });
    await writeFile(
      join(tmp, ".loopzero", "context", "notes.md"),
      "---\nname: notes\npath: docs/notes.md\n---\n",
    );
    await mkdir(join(tmp, "docs"));
    await writeFile(join(tmp, "docs", "notes.md"), "Deploy on Fridays.\n\n- never\n");
    const mgr = new FileContextManager(tmp, { manager: "file" }, true);
    await mgr.initialize();

    const snap = await mgr.snapshot();

    expect(snap.budget?.usedTokens).toBeTypeOf("number");
    expect(snap.sources.map((s) => s.path).sort()).toEqual(["LOOPZERO.md", "docs/notes.md"]);
    expect(JSON.stringify(snap)).not.toMatch(/Fridays|shipping/);
    const notes = mgr.internalAssemblySnapshot().sources.find((s) => s.name === "notes");
    expect(notes?.content).toBe("Deploy on Fridays.\n\n- never\n");
  });

  it("cuts a rule, a referenced file and an import at maxBytesPerFile, and says so", async () => {
    const long = `START ${"x".repeat(300)} END`;
    await mkdir(join(tmp, ".loopzero", "rules"), { recursive: true });
    await mkdir(join(tmp, ".loopzero", "context"), { recursive: true });
    await writeFile(join(tmp, "LOOPZERO.md"), long);
    await writeFile(join(tmp, "GEMINI.md"), "@imported.md");
    await writeFile(join(tmp, "imported.md"), long);
    await writeFile(join(tmp, "notes.md"), long);
    await writeFile(
      join(tmp, ".loopzero", "rules", "style.md"),
      `---\nalwaysApply: true\n---\n${long}`,
    );
    await writeFile(
      join(tmp, ".loopzero", "context", "notes.md"),
      "---\nname: notes\npath: notes.md\n---\n",
    );
    const mgr = new FileContextManager(tmp, { manager: "file", maxBytesPerFile: 100 }, true);
    await mgr.initialize();

    const { sources } = mgr.internalAssemblySnapshot();

    expect(sources).toHaveLength(4);
    for (const source of sources) {
      expect(source.status, source.name).toBe("summarized");
      expect(source.content.length, source.name).toBe(100);
      expect(source.content, source.name).toMatch(/^START[\s\S]*truncated by loopzero[\s\S]*END$/);
    }
  });
});
