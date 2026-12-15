/** The sections of a markdown document. */
import { type Line, linesOf, type Span } from "./spans.js";

export interface Section extends Span {
  /** The headings the section is under, outermost first. */
  readonly headings: readonly string[];
}

const HEADING = /^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The fence still open after `line`: a block closes with its own mark, at least as long. */
function fenceAfter(line: string, open: string | undefined): string | undefined {
  const mark = FENCE.exec(line)?.[1];
  if (mark === undefined) return open;
  if (open === undefined) return mark;
  const closes = mark.startsWith(open) && line.trim() === mark;
  return closes ? undefined : open;
}

interface Heading {
  readonly depth: number;
  readonly title: string;
}

/** Every line, with the heading it is. A line inside a code block is none. */
function* markedLines(document: string): Generator<{ line: Line; heading?: Heading }> {
  let fence: string | undefined;
  for (const line of linesOf(document)) {
    const [, marks, title] = (fence === undefined && HEADING.exec(line.text)) || [];
    fence = fenceAfter(line.text, fence);
    if (marks === undefined || title === undefined) yield { line };
    else yield { line, heading: { depth: marks.length, title } };
  }
}

/** Splits at headings. A heading right above another has no text of its own and stays with it. */
export function sectionsOf(document: string): Section[] {
  const sections: Section[] = [];
  let path: Heading[] = [];
  let start = 0;
  let hasBody = false;
  const close = (end: number): void => {
    sections.push({ start, end, headings: path.map(({ title }) => title) });
    start = end;
    hasBody = false;
  };
  for (const { line, heading } of markedLines(document)) {
    if (heading === undefined) {
      hasBody ||= line.text !== "";
      continue;
    }
    if (hasBody) close(line.start);
    path = [...path.filter(({ depth }) => depth < heading.depth), heading];
  }
  if (start < document.length) close(document.length);
  return sections;
}
