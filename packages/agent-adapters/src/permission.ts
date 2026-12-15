import { ConfigurationError } from "loopzero-sdk/errors";

/** A tool the other agent wants to use, before it runs. */
export interface PermissionRequest {
  readonly toolName: string;
  readonly input: unknown;
  /** The conversation of the LoopZero agent that called the tool, when it has one. */
  readonly threadId?: string;
  /** Aborts when the run that is waiting for the answer is cancelled. */
  readonly signal?: AbortSignal;
}

/** `true` lets the tool run. The object form tells the other agent why not. */
export type PermissionAnswer = boolean | { readonly allow: boolean; readonly message?: string };

/** Decides what the other agent may do. One that throws refuses. */
export type PermissionHandler = (
  request: PermissionRequest,
) => PermissionAnswer | Promise<PermissionAnswer>;

export interface PermissionVerdict {
  readonly allow: boolean;
  readonly message: string;
}

/** Throws the `ConfigurationError` of a tool created with nobody to answer for it. */
export function assertPermissionHandler(handler: unknown, tool: string): void {
  if (typeof handler === "function") return;
  throw new ConfigurationError(
    `${tool}: onPermissionRequest is required, because the agent behind this tool uses tools of its own`,
    { code: "permission_handler_required" },
  );
}

export async function decide(
  handler: PermissionHandler,
  request: PermissionRequest,
): Promise<PermissionVerdict> {
  try {
    const answer = await handler(request);
    const { allow, message } = typeof answer === "boolean" ? { allow: answer } : answer;
    return { allow: allow === true, message: message ?? "The user refused this tool." };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { allow: false, message: `The permission request failed: ${why}` };
  }
}
