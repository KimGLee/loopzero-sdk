import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CliAgentError, runClaudeCode, runCodex } from "../src/cli.js";

// Fields recorded from `claude -p --output-format json`, Claude Code 2.1.345, on 2026-12-15.
const ANSWERED = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: '{"word":"pong"}',
  structured_output: { word: "pong" },
  session_id: "56cba541-a1a9-4125-949a-4e42374fdc67",
};
const NOT_LOGGED_IN = {
  type: "result",
  subtype: "success",
  is_error: true,
  api_error: "no_credential",
  result: "Not logged in · Please run /login",
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cli-agent-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** An executable that stands in for the CLI. `body` sees `args`, `input` (stdin) and `fs`. */
async function fakeCli(body: string): Promise<string> {
  const file = join(dir, "agent");
  const source = `const fs = require("node:fs"); const args = process.argv.slice(2);
const input = fs.readFileSync(0, "utf8"); const flag = (name) => args[args.indexOf(name) + 1];
${body}`;
  await writeFile(file, `#!/usr/bin/env node\n${source}\n`);
  await chmod(file, 0o755);
  return file;
}

const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` };
const say = (message: unknown) =>
  `process.stdout.write(${JSON.stringify(JSON.stringify(message))});`;
const record = `fs.writeFileSync("seen.json", JSON.stringify({ args, input, env: process.env, cwd: process.cwd() }));`;
const seen = async () => JSON.parse(await readFile(join(dir, "seen.json"), "utf8"));

describe("runClaudeCode", () => {
  it("returns the answer and the structured output", async () => {
    const command = await fakeCli(say(ANSWERED));
    const schema = { type: "object" };

    const answer = await runClaudeCode({ command, prompt: "ping", cwd: dir, env, schema });

    expect(answer).toEqual({ text: '{"word":"pong"}', output: { word: "pong" } });
  });

  it("sends the prompt on stdin, in cwd, with only the environment it was given", async () => {
    const command = await fakeCli(record + say(ANSWERED));

    await runClaudeCode({ command, prompt: "a secret plan", cwd: dir, env: { ...env, A: "1" } });

    const call = await seen();
    expect(call.input).toBe("a secret plan");
    expect(call.args).not.toContain("a secret plan");
    expect(call.cwd).toBe(dir);
    expect(call.env.A).toBe("1");
    expect(call.env.HOME).toBeUndefined();
  });

  it("ignores the settings and MCP servers of the checkout and refuses what would ask", async () => {
    const command = await fakeCli(record + say(ANSWERED));

    await runClaudeCode({ command, prompt: "x", cwd: dir, env, allowedTools: ["Read", "Edit"] });

    const { args } = await seen();
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("Read,Edit");
  });

  // Claude Code 2.1.345 refuses a schema that names its dialect, as `z.toJSONSchema` does.
  it("leaves out the dialect of the schema", async () => {
    const command = await fakeCli(record + say(ANSWERED));
    const schema = { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object" };

    await runClaudeCode({ command, prompt: "x", cwd: dir, env, schema });

    const { args } = await seen();
    expect(JSON.parse(args[args.indexOf("--json-schema") + 1])).toEqual({ type: "object" });
  });

  it("fails with the reason Claude Code gives", async () => {
    const command = await fakeCli(`${say(NOT_LOGGED_IN)} process.exitCode = 1;`);

    const run = runClaudeCode({ command, prompt: "x", cwd: dir, env });

    await expect(run).rejects.toThrow("Not logged in · Please run /login");
    await expect(run).rejects.toMatchObject({ code: "cli_agent_failed", exitCode: 1 });
  });

  it("fails when a schema was asked for and no structured output came back", async () => {
    const { structured_output: _, ...answered } = ANSWERED;
    const command = await fakeCli(say(answered));

    const run = runClaudeCode({ command, prompt: "x", cwd: dir, env, schema: { type: "object" } });

    await expect(run).rejects.toMatchObject({ code: "cli_agent_invalid_output" });
  });
});

describe("runCodex", () => {
  const answer = (text: string) =>
    `fs.writeFileSync(flag("--output-last-message"), ${JSON.stringify(text)});`;

  it("returns the last message, read-only unless told otherwise", async () => {
    const command = await fakeCli(record + answer("Looks right."));

    const result = await runCodex({ command, prompt: "review", cwd: dir, env });

    expect(result).toEqual({ text: "Looks right." });
    const { args, input } = await seen();
    expect(input).toBe("review");
    expect(args[args.indexOf("--sandbox") + 1]).toBe("read-only");
  });

  it("passes the schema in a file and parses the answer", async () => {
    const command = await fakeCli(
      `${answer('{"approved":false}')} fs.copyFileSync(flag("--output-schema"), "schema.json");`,
    );
    const schema = { type: "object", required: ["approved"] };

    const result = await runCodex({ command, prompt: "review", cwd: dir, env, schema });

    expect(result.output).toEqual({ approved: false });
    expect(JSON.parse(await readFile(join(dir, "schema.json"), "utf8"))).toEqual(schema);
  });

  it("fails when the answer to a schema is not JSON", async () => {
    const command = await fakeCli(answer("Sure, looks fine!"));

    const run = runCodex({ command, prompt: "x", cwd: dir, env, schema: { type: "object" } });

    await expect(run).rejects.toMatchObject({ code: "cli_agent_invalid_output" });
  });

  it("fails with the end of stderr when it exits with an error", async () => {
    const command = await fakeCli(
      `console.error("Error: Not logged in. Run codex login."); process.exitCode = 1;`,
    );

    const run = runCodex({ command, prompt: "x", cwd: dir, env });

    await expect(run).rejects.toThrow("Error: Not logged in. Run codex login.");
  });
});

describe("a run that does not end by itself", () => {
  // The grandchild is what a shell command started by the agent would be.
  const hang = `const child = require("node:child_process").spawn("sleep", ["60"], { stdio: "inherit" });
fs.writeFileSync("pid", String(child.pid)); setInterval(() => {}, 1000);`;
  const grandchildIsAlive = async () => {
    const pid = Number(await readFile(join(dir, "pid"), "utf8"));
    try {
      // A killed process nobody has reaped yet still has a pid: read its state.
      return !/^\d+ \(.*\) Z/.test(await readFile(`/proc/${pid}/stat`, "utf8"));
    } catch {
      return false;
    }
  };

  it.skipIf(process.platform !== "linux")("is stopped with its children on timeout", async () => {
    const command = await fakeCli(hang);

    const run = runClaudeCode({ command, prompt: "x", cwd: dir, env, timeoutMs: 1_500 });

    await expect(run).rejects.toMatchObject({ code: "cli_agent_timed_out" });
    await expect.poll(grandchildIsAlive).toBe(false);
  });

  it.skipIf(process.platform !== "linux")("is stopped with its children on abort", async () => {
    const command = await fakeCli(hang);
    const controller = new AbortController();

    const run = runCodex({ command, prompt: "x", cwd: dir, env, signal: controller.signal });
    const outcome = expect(run).rejects.toThrow("the owner cancelled");
    await expect.poll(() => grandchildIsAlive(), { timeout: 5_000 }).toBe(true);
    controller.abort(new Error("the owner cancelled"));

    await outcome;
    await expect.poll(grandchildIsAlive).toBe(false);
  });

  it("does not start when the signal is already aborted", async () => {
    const command = await fakeCli(record);
    const signal = AbortSignal.abort(new Error("too late"));

    await expect(runCodex({ command, prompt: "x", cwd: dir, env, signal })).rejects.toThrow(
      "too late",
    );
    await expect(seen()).rejects.toThrow("ENOENT");
  });
});

it("fails with a typed error when the command is not installed", async () => {
  const run = runCodex({ command: join(dir, "missing"), prompt: "x", cwd: dir, env });

  await expect(run).rejects.toBeInstanceOf(CliAgentError);
  await expect(run).rejects.toMatchObject({ code: "cli_agent_not_started" });
});
