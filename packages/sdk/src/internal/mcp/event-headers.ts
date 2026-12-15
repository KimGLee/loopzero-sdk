/**
 * The routing headers of `events/*` requests over Streamable HTTP (SEP-3415). Revision 2026-07-28
 * asks for `Mcp-Name` with the event name, and for `Mcp-Param-*` with each argument the event's
 * schema marks. The official client adds them for the methods of the core protocol only.
 *
 * @internal
 */

type Schema = { properties?: Record<string, Schema>; "x-mcp-header"?: unknown };

/** A value as an HTTP field value, in the Base64 form of the protocol when it is not plain ASCII. */
function fieldValue(value: string): string {
  const plain = /^[\t\x20-\x7e]+$/.test(value) && value === value.trim();
  if (plain && !(value.startsWith("=?base64?") && value.endsWith("?="))) return value;
  return `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function isHeaderValue(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);
}

function addArguments(headers: Headers, schema: Schema, args: unknown): void {
  if (typeof args !== "object" || args === null) return;
  for (const [key, property] of Object.entries(schema.properties ?? {})) {
    const value = (args as Record<string, unknown>)[key];
    const name = property["x-mcp-header"];
    if (typeof name === "string" && isHeaderValue(value)) {
      headers.set(`Mcp-Param-${name}`, fieldValue(String(value)));
    }
    addArguments(headers, property, value);
  }
}

/** Remembers what `events/list` says about each event, and heads the requests that name one. */
export class EventHeaders {
  private readonly schemas = new Map<string, Schema>();

  /** Takes the `result` of `events/list`. */
  learn(result: unknown): void {
    const events = (result as { events?: unknown } | undefined)?.events;
    if (!Array.isArray(events)) return;
    for (const event of events as { name?: unknown; inputSchema?: unknown }[]) {
      if (typeof event?.name === "string") {
        this.schemas.set(event.name, (event.inputSchema ?? {}) as Schema);
      }
    }
  }

  /** `fetchImpl`, with the headers on the requests of revision 2026-07-28 that need them. */
  on(fetchImpl: typeof fetch): typeof fetch {
    return (url, init) => {
      const headers = new Headers(init?.headers);
      if (!headers.get("mcp-method")?.startsWith("events/")) return fetchImpl(url, init);
      const { params } = JSON.parse(String(init?.body)) as {
        params?: { name?: unknown; arguments?: unknown };
      };
      if (typeof params?.name !== "string") return fetchImpl(url, init);
      headers.set("Mcp-Name", fieldValue(params.name));
      addArguments(headers, this.schemas.get(params.name) ?? {}, params.arguments);
      return fetchImpl(url, { ...init, headers });
    };
  }
}
