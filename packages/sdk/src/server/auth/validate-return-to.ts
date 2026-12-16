/**
 * Clamp a caller-supplied `returnTo` to a same-origin destination, falling back
 * to `'/'` for anything else. This is the open-redirect guard for a post-login
 * redirect (`loopzero-sdk/server/auth`; OWASP A01:2021, v1.1 EC-2). Without it,
 * `/login?returnTo=https://evil.com` would send the freshly authenticated session
 * to an attacker's domain.
 *
 *   validateReturnTo(req.query.returnTo, new URL("https://app.example.com"));
 *
 * Pure and synchronous. It never throws and always returns a string:
 *   - undefined / empty / whitespace-only `returnTo` -> `'/'`
 *   - protocol-relative `//evil.com` -> `'/'` (a browser would resolve it against
 *     the current protocol)
 *   - absolute URL whose origin differs from `baseUrl.origin` -> `'/'`
 *   - absolute URL on `baseUrl.origin` -> its `pathname + search + hash`, with
 *     the origin dropped
 *   - relative path starting with `'/'` -> kept verbatim when it resolves to `baseUrl.origin`
 *   - anything else, including `javascript:` and `data:` -> `'/'`
 *
 * `baseUrl` is compared by ORIGIN only (scheme + host + port); its path is
 * ignored, so an app mounted under a sub-path gets no extra containment from it.
 *
 * Trap: this defends the origin, not the route. A same-origin relative path is
 * returned unchanged — `..` segments included, and with no notion of whether the
 * user is allowed there. Authorise the destination separately.
 */
export function validateReturnTo(returnTo: string | undefined, baseUrl: URL): string {
  if (typeof returnTo !== "string") return "/";
  const path = pathWithin(returnTo.trim(), baseUrl.origin);
  // What a browser makes of the path decides, not how it is spelled.
  return path !== undefined && originOf(path, baseUrl) === baseUrl.origin ? path : "/";
}

/** The path `value` asks for: itself, or the one of an absolute URL on `origin`. */
function pathWithin(value: string, origin: string): string | undefined {
  if (value.startsWith("/")) return value;
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.origin === origin ? url.pathname + url.search + url.hash : undefined;
}

function originOf(path: string, baseUrl: URL): string | undefined {
  return URL.canParse(path, baseUrl.origin) ? new URL(path, baseUrl).origin : undefined;
}
