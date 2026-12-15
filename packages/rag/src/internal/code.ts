/** Finds where top-level declarations begin, by layout: no parser, so it works for any language. */
import { linesOf, type Span } from "./spans.js";

/** Comments, decorators, attributes and preprocessor lines belong to the declaration after them. */
const LEADS_IN = /^(?:\/\/|\/\*|#|@|--|"""|''')/;

/** A line at the margin that goes on with the block above: a closer, or the next arm of it. */
const CONTINUES =
  /^(?:[)\]}>{,;:?|&+=]|\.(?!\w*\()|(?:else|elif|except|finally|catch|rescue|ensure|end|fi|done|esac|where)\b)/;

/** Lines inside a block comment that starts at the margin. */
function insideBlockComment(line: string, open: boolean): boolean {
  if (open) return !line.includes("*/");
  return line.startsWith("/*") && !line.includes("*/");
}

/**
 * One range per declaration, each with the comments and decorators above it. Together they cover the
 * whole source. Code that is not laid out by indentation comes back as few, large ranges.
 */
export function declarationSpans(source: string): Span[] {
  const starts = [0];
  let comment = false;
  let leadIn: number | undefined;
  for (const { start, text } of linesOf(source)) {
    const commented = comment;
    comment = insideBlockComment(text, comment);
    if (text === "" || commented || /^\s/.test(text) || CONTINUES.test(text)) continue;
    if (LEADS_IN.test(text)) {
      leadIn ??= start;
      continue;
    }
    starts.push(leadIn ?? start);
    leadIn = undefined;
  }
  const unique = [...new Set(starts)];
  return unique.map((start, index) => ({ start, end: unique[index + 1] ?? source.length }));
}
