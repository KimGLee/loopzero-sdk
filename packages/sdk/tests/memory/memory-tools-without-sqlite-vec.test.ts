import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ConfigurationError } from "../../src/errors.js";
import { Agent } from "../../src/index.js";
import { setDiagnosticsSink } from "../../src/internal/diagnostics.js";
import { startScriptedModelServer } from "../../src/testing/index.js";

/*
 * Embeddings configured, the optional sqlite-vec extension missing. Keyword search and direct reads
 * do not need vectors, so both memory tools stay, and the operator is told why semantic search is off.
 */

vi.mock("../../src/internal/memory/sqlite-vec-loader.js", () => ({
  loadSqliteVecExtension: async () => {
    throw new ConfigurationError("sqlite-vec extension unavailable. Cause: not installed", {
      code: "sqlite_vec_unavailable",
    });
  },
}));

let cwd: string;
const diagnostics: string[] = [];

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "loopzero-memory-no-vec-"));
  diagnostics.length = 0;
  setDiagnosticsSink((line) => diagnostics.push(line));
});

afterEach(async () => {
  setDiagnosticsSink(undefined);
  vi.unstubAllEnvs();
  await rm(cwd, { recursive: true, force: true });
});

it("keeps memory_search and memory_get when embeddings are on and sqlite-vec is missing", async () => {
  const server = await startScriptedModelServer({ steps: [{ text: "ok" }] });
  vi.stubEnv("OPENAI_API_KEY", "sk-local-test-only");
  vi.stubEnv("OPENAI_API_BASE_URL", server.model.url ?? "");
  try {
    const agent = await Agent.create({
      apiKey: "local",
      model: server.model,
      local: { cwd },
      memory: { enabled: true, index: { embedding: { provider: "openai" } } },
    });
    await (await agent.send("hello")).wait();
    await agent.dispose();

    const tools = (server.requests[0] as { tools?: Array<{ function: { name: string } }> }).tools;
    expect(tools?.map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining(["memory_search", "memory_get"]),
    );
    expect(diagnostics.join("")).toContain("keyword search");
  } finally {
    await server.close();
  }
});
