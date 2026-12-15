/** Splitting a text into ranges of itself, so no character is lost or invented. */

/** A range of the document, `end` excluded. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** From the strongest break to the weakest. A break stays with the text before it. */
const BREAKS = [/\n[ \t]*\n\s*/g, /\n\s*/g, /[.!?;:]\s+/g, /\s+/g];

function cutAfter(text: string, { start, end }: Span, pattern: RegExp): Span[] {
  const spans: Span[] = [];
  let from = start;
  for (const match of text.slice(start, end).matchAll(pattern)) {
    const to = start + match.index + match[0].length;
    if (to > from) spans.push({ start: from, end: to });
    from = to;
  }
  if (from < end) spans.push({ start: from, end });
  return spans;
}

/** Text with no break at all, in pieces that do not part a surrogate pair. */
function cutAnywhere(text: string, { start, end }: Span, max: number): Span[] {
  const spans: Span[] = [];
  let from = start;
  while (from < end) {
    let to = Math.min(from + max, end);
    const splitsPair = to < end && to - from > 1 && /[\uD800-\uDBFF]/.test(text[to - 1] ?? "");
    if (splitsPair) to -= 1;
    spans.push({ start: from, end: to });
    from = to;
  }
  return spans;
}

/** Joins neighbours while they fit in `max`. */
export function packed(spans: readonly Span[], max: number): Span[] {
  const out: Span[] = [];
  for (const span of spans) {
    const last = out.at(-1);
    if (last !== undefined && span.end - last.start <= max) {
      out[out.length - 1] = { start: last.start, end: span.end };
    } else {
      out.push(span);
    }
  }
  return out;
}

/** `span` in pieces of at most `max` characters, cut at the strongest break that gives them. */
export function splitToFit(text: string, span: Span, max: number, level = 0): Span[] {
  if (span.end - span.start <= max) return [span];
  const pattern = BREAKS[level];
  if (pattern === undefined) return cutAnywhere(text, span, max);
  const pieces = cutAfter(text, span, pattern).flatMap((piece) =>
    splitToFit(text, piece, max, level + 1),
  );
  return packed(pieces, max);
}

export interface Line extends Span {
  readonly text: string;
}

/** The lines of a text, each range with its line break. */
export function linesOf(text: string): Line[] {
  return cutAfter(text, { start: 0, end: text.length }, /\n/g).map((span) => ({
    ...span,
    text: text.slice(span.start, span.end).trimEnd(),
  }));
}
