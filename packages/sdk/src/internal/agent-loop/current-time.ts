/**
 * `SendOptions.currentTime`: the block that tells the model what time it is. It is rendered once
 * per LLM request and sent after the cached system prompt, so a changing clock never invalidates
 * the cached prefix.
 */
import { ConfigurationError } from "../../errors.js";
import type { CurrentTimeOptions } from "../../types/run.js";

const PRECISIONS = ["minute", "hour", "day"] as const;

/**
 * Fail fast on an option the block could not render.
 *
 * @throws ConfigurationError with code `invalid_current_time` for an unknown precision, an empty
 *   time zone list, or a time zone `Intl` does not know.
 */
export function validateCurrentTime(options: CurrentTimeOptions | undefined): void {
  if (options === undefined) return;
  const precision: unknown = options.precision;
  if (precision !== undefined && !PRECISIONS.includes(precision as (typeof PRECISIONS)[number])) {
    throw invalid(`precision must be one of ${PRECISIONS.join(", ")}, got ${String(precision)}`);
  }
  if (options.timeZones === undefined) return;
  if (options.timeZones.length === 0) throw invalid("timeZones must name at least one time zone");
  for (const timeZone of options.timeZones) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone });
    } catch {
      throw invalid(`timeZones holds ${JSON.stringify(timeZone)}, which is not an IANA time zone`);
    }
  }
}

function invalid(detail: string): ConfigurationError {
  return new ConfigurationError(`SendOptions.currentTime.${detail}`, {
    code: "invalid_current_time",
  });
}

/** One line per time zone, e.g. `Monday 2026-12-14 09:41 UTC`, wrapped in `<current-time>`. */
export function renderCurrentTime(options: CurrentTimeOptions): string {
  const now = (options.now ?? (() => new Date()))();
  const precision = options.precision ?? "minute";
  const lines = (options.timeZones ?? ["UTC"]).map((timeZone) =>
    renderInZone(now, precision, timeZone),
  );
  return `<current-time>\n${lines.join("\n")}\n</current-time>`;
}

function renderInZone(
  now: Date,
  precision: CurrentTimeOptions["precision"],
  timeZone: string,
): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  const date = `${parts.weekday} ${parts.year}-${parts.month}-${parts.day}`;
  if (precision === "day") return `${date} ${timeZone}`;
  const minute = precision === "hour" ? "00" : parts.minute;
  return `${date} ${parts.hour}:${minute} ${timeZone}`;
}
