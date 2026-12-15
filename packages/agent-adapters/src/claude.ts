/** `loopzero-agent-adapters/claude`: a Claude Agent SDK agent as a tool. */

import {
  query as claudeQuery,
  type Options,
  type SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { type CustomTool, ToolError } from "loopzero-sdk";
import { ConfigurationError } from "loopzero-sdk/errors";
import { promptTool, RecentMap, type SubagentCall } from "./conversation.js";
import { assertPermissionHandler, decide, type PermissionHandler } from "./permission.js";

export type { PermissionAnswer, PermissionHandler, PermissionRequest } from "./permission.js";

/** Where the id of each conversation's Claude session is kept. */
export interface ClaudeSessionIds {
  get(threadId: string): Promise<string | undefined> | string | undefined;
  set(threadId: string, sessionId: string): Promise<void> | void;
  delete(threadId: string): Promise<void> | void;
}

/**
 * The `Options` of `@anthropic-ai/claude-agent-sdk`. The usual ones are spelled out and any other
 * passes through as it is, except the ones this tool decides.
 */
export interface ClaudeAgentOptions {
  readonly cwd?: string;
  readonly model?: string;
  readonly systemPrompt?: unknown;
  /** Tools Claude uses without asking. */
  readonly allowedTools?: string[];
  readonly disallowedTools?: string[];
  readonly mcpServers?: Readonly<Record<string, unknown>>;
  readonly permissionMode?: string;
  readonly maxTurns?: number;
  readonly maxBudgetUsd?: number;
  readonly settingSources?: ("user" | "project" | "local")[];
  /** The environment of the Claude Code process. Omitted, this process's own. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly abortController?: never;
  readonly allowDangerouslySkipPermissions?: never;
  readonly canUseTool?: never;
  readonly continue?: never;
  readonly forkSession?: never;
  readonly persistSession?: never;
  readonly resume?: never;
  readonly sessionId?: never;
  readonly [option: string]: unknown;
}

/** Options of {@link createClaudeAgentTool}. */
export interface ClaudeAgentToolOptions {
  readonly name: string;
  readonly description: string;
  /**
   * Decides on each tool Claude wants to use that `options.allowedTools` and `options.permissionMode`
   * do not already settle.
   */
  readonly onPermissionRequest: PermissionHandler;
  /**
   * `settingSources` is `[]` unless you set it: the settings files of this computer are not read,
   * because an allow rule in them would answer before `onPermissionRequest`.
   */
  readonly options?: ClaudeAgentOptions;
  /** Your Anthropic API key. Omitted, `ANTHROPIC_API_KEY`. */
  readonly apiKey?: string;
  /**
   * `false` starts over on every call. Omitted, a conversation continues its Claude session, whose id
   * is kept in memory; pass a store of your own to continue it after a restart.
   */
  readonly resume?: false | ClaudeSessionIds;
  /** Replaces the `query` of the Claude Agent SDK. */
  // biome-ignore lint/suspicious/noExplicitAny: naming the SDK's types here would make every consumer compile them
  readonly query?: (params: any) => AsyncIterable<unknown>;
}

/** Set when Claude Code reaches its models through a cloud account instead of an API key. */
const CLOUD_SWITCHES = [
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];

type Env = NonNullable<Options["env"]>;

/** The environment of the Claude Code process: your key, and never a claude.ai login. */
function environmentOf({ name, apiKey, options }: ClaudeAgentToolOptions): Env {
  const env: Env = { ...(options?.env ?? process.env) };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  if (apiKey !== undefined) env.ANTHROPIC_API_KEY = apiKey;
  if (!env.ANTHROPIC_API_KEY && !CLOUD_SWITCHES.some((name) => env[name])) {
    throw new ConfigurationError(`${name}: set ANTHROPIC_API_KEY or pass apiKey`, {
      code: "anthropic_api_key_missing",
    });
  }
  return env;
}

function textOf(result: SDKResultMessage | undefined): string {
  if (result === undefined) throw new ToolError("The agent ended without an answer.");
  if (result.subtype !== "success") {
    const why = result.errors.join("\n") || result.subtype.replaceAll("_", " ");
    throw new ToolError(`The agent stopped: ${why}`, { code: result.subtype });
  }
  if (result.is_error) throw new ToolError(`The agent failed: ${result.result}`);
  return result.result;
}

function isMissingSession(error: unknown): boolean {
  return error instanceof Error && error.message.includes("No conversation found");
}

/**
 * A tool that hands a task to a Claude Agent SDK agent and returns its answer. Within one
 * conversation of your agent, each call continues the same Claude session.
 */
export function createClaudeAgentTool(config: ClaudeAgentToolOptions): CustomTool {
  const { onPermissionRequest, options, resume } = config;
  const query = (config.query ?? claudeQuery) as typeof claudeQuery;
  assertPermissionHandler(onPermissionRequest, config.name);
  const env = environmentOf(config);
  const sessions: ClaudeSessionIds | undefined =
    resume === false ? undefined : (resume ?? new RecentMap<string>());

  const optionsFor = (call: SubagentCall, sessionId: string | undefined): Options => {
    const abortController = new AbortController();
    const abort = () => abortController.abort(call.signal?.reason);
    if (call.signal?.aborted) abort();
    else call.signal?.addEventListener("abort", abort, { once: true });
    return {
      settingSources: [],
      ...(options as Options | undefined),
      // After the caller's own, so JavaScript cannot switch the questions off either.
      allowDangerouslySkipPermissions: false,
      persistSession: sessions !== undefined,
      env,
      abortController,
      ...(sessionId === undefined ? {} : { resume: sessionId }),
      canUseTool: async (toolName, input, { signal }) => {
        const { threadId } = call;
        const verdict = await decide(onPermissionRequest, { toolName, input, threadId, signal });
        return verdict.allow
          ? { behavior: "allow", updatedInput: input }
          : { behavior: "deny", message: verdict.message };
      },
    };
  };

  const ask = async (call: SubagentCall, sessionId?: string) => {
    let result: SDKResultMessage | undefined;
    for await (const message of query({
      prompt: call.prompt,
      options: optionsFor(call, sessionId),
    })) {
      if (message.type === "result") result = message;
    }
    return result;
  };

  return promptTool(config, async (call) => {
    const { threadId } = call;
    if (sessions === undefined || threadId === undefined) return textOf(await ask(call));
    const result = await ask(call, await sessions.get(threadId)).catch(async (error: unknown) => {
      if (isMissingSession(error)) await sessions.delete(threadId);
      throw error;
    });
    if (result) await sessions.set(threadId, result.session_id);
    return textOf(result);
  });
}
