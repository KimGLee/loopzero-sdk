import { afterEach, describe, expect, it } from "vitest";

import { Agent, Cron, LoopZero } from "../../src/index.js";
import { assertGoldenHasContractSignal, normalizeForGolden } from "../helpers/normalize.js";
import { createTempWorkspace, type TempWorkspace, useTempCwd } from "../helpers/temp-workspace.js";
import localDownloadUnsupportedErrorGolden from "./artifacts/local-download-unsupported-error.json";
import localListEmptyGolden from "./artifacts/local-list-empty.json";
import localJobGolden from "./cron/local-job.json";
import meGolden from "./loopzero/me.json";
import modelsGolden from "./loopzero/models.json";
import repositoriesGolden from "./loopzero/repositories.json";

/**
 * A cloud agent has no local working directory, so these cases pass no `local.cwd` — but the agent
 * REGISTRY still lands under `process.cwd()`, which during a test run is `packages/sdk/` itself.
 * Measured 2026-09-01: this file wrote a real `.loopzero/agents/registry.json` into the package tree
 * on every run, invisible to `git status` because `.gitignore` hides it.
 *
 * Passing a `local.cwd` to a cloud agent would be a lie about what the agent is; redirecting
 * `process.cwd()` for the file is the honest fix, and is why this helper exists.
 */
useTempCwd();

describe("catalog, cron, and artifacts golden contracts", () => {
  let workspace: TempWorkspace | undefined;

  afterEach(async () => {
    await workspace?.cleanup();
    workspace = undefined;
  });

  it("matches normalized LoopZero account and catalog goldens", async () => {
    const options = { apiKey: "loopzero_test_contract_key" };

    const me = normalizeForGolden(await LoopZero.me(options));
    const models = normalizeForGolden(await LoopZero.models.list(options));
    const repositories = normalizeForGolden(await LoopZero.repositories.list(options));

    assertGoldenHasContractSignal(me);
    assertGoldenHasContractSignal(models);
    expect(me).toEqual(meGolden);
    expect(models).toEqual(modelsGolden);
    expect(repositories).toEqual(repositoriesGolden);
  });

  it("matches normalized local cron job golden", async () => {
    workspace = await createTempWorkspace("simple-node-project");
    const agent = await Agent.create({
      apiKey: "loopzero_test_contract_key",
      model: { id: "google/gemini-2.0-flash-001" },
      local: { cwd: workspace.cwd },
    });

    const job = await Cron.create({
      cron: "@hourly",
      timezone: "UTC",
      message: "Run local scheduled task",
      agentId: agent.agentId,
    });
    const normalized = normalizeForGolden(job);

    assertGoldenHasContractSignal(normalized);
    expect(normalized).toEqual(localJobGolden);
  });

  it("matches normalized local artifacts goldens", async () => {
    workspace = await createTempWorkspace("simple-node-project");
    const agent = await Agent.create({
      apiKey: "loopzero_test_contract_key",
      model: { id: "google/gemini-2.0-flash-001" },
      local: { cwd: workspace.cwd },
    });

    const artifacts = await agent.listArtifacts();
    expect(normalizeForGolden(artifacts)).toEqual(localListEmptyGolden);

    await expect(agent.downloadArtifact("report.txt")).rejects.toSatisfy((error: unknown) => {
      const normalized = normalizeForGolden(error);
      assertGoldenHasContractSignal(normalized);
      expect(normalized).toEqual(localDownloadUnsupportedErrorGolden);
      return true;
    });
  });
});
