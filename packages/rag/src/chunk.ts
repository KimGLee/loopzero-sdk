/** Splits a document into passages small enough to embed and to quote. */
import { ConfigurationError } from "loopzero-sdk/errors";
import { declarationSpans } from "./internal/code.js";
import { sectionsOf } from "./internal/markdown.js";
import { packed, type Span, splitToFit } from "./internal/spans.js";

export type ChunkStrategy = "recursive" | "markdown" | "code";

export interface ChunkOptions {
  /**
   * - `recursive` cuts at paragraphs, then lines, then sentences, then words.
   * - `markdown` cuts at headings first, and tells each chunk the headings it is under.
   * - `code` cuts between top-level declarations first, and keeps comments with the one below.
   *
   * Default `recursive`.
   */
  strategy?: ChunkStrategy;
  /** The longest chunk, in characters. Default 1000. */
  maxChars?: number;
  /**
   * How many characters a chunk repeats from the end of the one before. Default 0. Chunks stay
   * within `maxChars`.
   */
  overlap?: number;
}

/** A passage of the document. `text` is `document.slice(start, end)`. */
export interface Chunk {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** For `markdown`: the headings it is under, outermost first. */
  readonly headings?: readonly string[];
}

const DEFAULT_MAX_CHARS = 1_000;

function checked({ maxChars = DEFAULT_MAX_CHARS, overlap = 0 }: ChunkOptions): {
  maxChars: number;
  overlap: number;
} {
  const valid =
    Number.isInteger(maxChars) && maxChars > 0 && Number.isInteger(overlap) && overlap >= 0;
  if (valid && overlap < maxChars) return { maxChars, overlap };
  throw new ConfigurationError(
    `chunk: maxChars must be a positive integer and overlap one below it, got maxChars ${maxChars} and overlap ${overlap}`,
    { code: "invalid_chunk_options" },
  );
}

function chunkOf(document: string, span: Span, headings?: readonly string[]): Chunk[] {
  const raw = document.slice(span.start, span.end);
  const text = raw.trimEnd();
  // Leading space is indentation, so it stays. Blank lines above the text go.
  const lead = /^(?:[ \t]*\r?\n)+/.exec(text)?.[0].length ?? 0;
  if (text.trim() === "") return [];
  const start = span.start + lead;
  const end = span.start + text.length;
  return [{ text: document.slice(start, end), start, end, ...(headings ? { headings } : {}) }];
}

/** Each range but the first begins up to `overlap` characters earlier, at a word. */
function overlapping(document: string, spans: readonly Span[], overlap: number): Span[] {
  if (overlap === 0) return [...spans];
  return spans.map((span, index) => {
    const previous = spans[index - 1];
    if (previous === undefined) return span;
    const from = Math.max(previous.start, span.start - overlap);
    const space = document.slice(from, span.start).search(/\s\S/);
    return from === previous.start || space === -1
      ? { start: from === previous.start ? from : span.start, end: span.end }
      : { start: from + space + 1, end: span.end };
  });
}

/** The passages of `document`, in order. Text that is only white space gives none. */
export function chunk(document: string, options: ChunkOptions = {}): Chunk[] {
  const { maxChars, overlap } = checked(options);
  const room = maxChars - overlap;
  const splitUp = (span: Span): Span[] => splitToFit(document, span, room);
  if (options.strategy === "markdown") {
    return sectionsOf(document).flatMap(({ headings, ...section }) =>
      overlapping(document, splitUp(section), overlap).flatMap((span) =>
        chunkOf(document, span, headings),
      ),
    );
  }
  const spans =
    options.strategy === "code"
      ? packedDeclarations(document, room, splitUp)
      : splitUp({ start: 0, end: document.length });
  return overlapping(document, spans, overlap).flatMap((span) => chunkOf(document, span));
}

/** Small declarations share a chunk. One that does not fit is split by itself. */
function packedDeclarations(source: string, room: number, splitUp: (span: Span) => Span[]): Span[] {
  return packed(declarationSpans(source), room).flatMap(splitUp);
}
