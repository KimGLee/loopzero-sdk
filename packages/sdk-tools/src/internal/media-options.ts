/** Boundary validation shared by the media entry points: zod issues become one readable line. */
import type { z } from "zod";

export function parseMediaOptions<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  fail: (message: string) => Error,
): z.output<Schema> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((issue) => {
    const path = issue.path.join(".");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
  throw fail(`invalid options: ${issues.join("; ")}`);
}
