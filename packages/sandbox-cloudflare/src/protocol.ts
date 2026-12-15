/** What the two halves of this package say to each other. */

/** The body of `POST /sandboxes/:id/exec`. */
export interface ExecRequest {
  readonly command: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
}

/** Its answer. The worker sends spaces before it while the command runs, which JSON allows. */
export interface ExecAnswer {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
}

/** Sent in place of an {@link ExecAnswer} when the container failed after the answer had begun. */
export interface ExecFailure {
  readonly error: string;
}

export const SANDBOX_ROUTE = /^\/sandboxes\/([A-Za-z0-9-]{1,64})(\/exec|\/file)?$/;
