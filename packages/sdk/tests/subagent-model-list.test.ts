import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { discoverSubagents } from "../src/subagents-loader.js";
import { createTempWorkspace } from "./helpers/temp-workspace.js";

it("an agent whose model is a list is refused, naming the file", async () => {
  const workspace = await createTempWorkspace();
  const dir = join(workspace.cwd, ".loopzero", "agents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "weather-bot.md"),
    "---\nname: weather-bot\nmodel: [openai/gpt-4o-mini]\n---\nReport weather.",
  );

  await expect(discoverSubagents(workspace.cwd)).rejects.toMatchObject({
    code: "subagent_model_not_string",
    message: expect.stringContaining("weather-bot.md"),
  });
});
