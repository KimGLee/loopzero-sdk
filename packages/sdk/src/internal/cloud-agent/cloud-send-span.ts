import type { RunResult } from "../../types/run.js";
import { SPAN_NAMES } from "../telemetry/span-names.js";
import type { OTelSpan, TelemetryHandle } from "../telemetry/tracer.js";

/** OpenTelemetry's `SpanStatusCode.ERROR`. */
const SPAN_STATUS_ERROR = 2;

/**
 * The `agent.send` span of one cloud send: started when the send is accepted, ended with the run's
 * status when the run resolves, or with the error when the run could not be created. The local
 * runtime emits the same span (`LocalAgent.send`).
 *
 * @internal
 */
export class CloudSendSpan {
  private readonly span: OTelSpan;

  constructor(telemetry: TelemetryHandle, agentId: string, modelId: string | undefined) {
    this.span = telemetry.startSpan(SPAN_NAMES.AGENT_SEND, {
      agentId,
      ...(modelId !== undefined ? { model: modelId } : {}),
    });
  }

  /** End the span when `settled` resolves, with the run's status, or rejects, with the error. */
  endWith(settled: Promise<RunResult>): void {
    settled.then(
      (result) => {
        this.span.setAttribute("run.status", result.status);
        if (result.status === "error") {
          this.span.setStatus({ code: SPAN_STATUS_ERROR, message: result.error?.message ?? "" });
        }
        this.span.end();
      },
      (err: unknown) => this.fail(err),
    );
  }

  /** End the span for a send that produced no run. */
  fail(err: unknown): void {
    this.span.recordException(err);
    this.span.setStatus({
      code: SPAN_STATUS_ERROR,
      message: err instanceof Error ? err.message : String(err),
    });
    this.span.end();
  }
}
