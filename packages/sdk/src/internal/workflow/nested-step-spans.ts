import type { Step, StepResult } from "../../types/workflow.js";
import type { DispatchFn, StepExecution } from "./step-execution.js";
import { startWorkflowStepSpan } from "./telemetry.js";

/**
 * Wraps `dispatch` so every step a composite step (parallel, branch, foreach, dowhile) runs gets its
 * own `workflow.step.<id>` span. Only the top-level steps had one, so a trace showed nothing of what
 * ran inside them. The wrapper passes itself down, so steps nested at any depth get a span too.
 *
 * @internal
 */
export function traceNestedSteps(dispatch: DispatchFn): DispatchFn {
  const traced: DispatchFn = async (
    step: Step,
    input: unknown,
    exec: StepExecution,
  ): Promise<StepResult> => {
    const span = startWorkflowStepSpan({ stepId: step.id, kind: step.kind, attempt: 1 });
    try {
      const result = await dispatch(step, input, { ...exec, dispatch: traced });
      span.setAttribute("step.status", result.status);
      span.setAttribute("step.attempts", result.attempts);
      return result;
    } catch (err) {
      span.setAttribute("step.status", "failed");
      throw err;
    } finally {
      span.end();
    }
  };
  return traced;
}
