import { describe, expect, it } from "vitest";
import { type ChunkOptions, chunk } from "../src/index.js";

const TYPESCRIPT = `import { readFile } from "node:fs/promises";

/** Loads the settings. */
export async function load(path: string): Promise<string> {
  const text = await readFile(path, "utf8");

  return text.trim();
}

@sealed
class Store {
  private items = new Map<string, number>();

  add(key: string): void {
    this.items.set(key, 1);
  }
}

export const LIMIT = 10;
`;

const PYTHON = `import os

# Reads the port.
@cached
def port():
    if "PORT" in os.environ:
        return int(os.environ["PORT"])

    return 8080

try:
    import fast
except ImportError:
    fast = None
`;

const starts = (text: string, options: ChunkOptions) =>
  chunk(text, options).map((each) => each.text.split("\n")[0]);

describe("chunk with the code strategy", () => {
  it("splits typescript source on declaration boundaries before character limits", () => {
    const chunks = chunk(TYPESCRIPT, { strategy: "code", maxChars: 200 });

    expect(chunks.map(({ text }) => text.split("\n")[0])).toEqual([
      'import { readFile } from "node:fs/promises";',
      "/** Loads the settings. */",
      "@sealed",
    ]);
    expect(chunks[1]?.text.endsWith("return text.trim();\n}")).toBe(true);
  });

  it("splits a declaration that does not fit at its own lines", () => {
    const chunks = chunk(TYPESCRIPT, { strategy: "code", maxChars: 80 });

    expect(chunks.every(({ text }) => text.length <= 80)).toBe(true);
    expect(chunks.some(({ text }) => text.startsWith("/** Loads"))).toBe(true);
  });

  it("keeps comments, decorators and the arms of a block together in python", () => {
    expect(starts(PYTHON, { strategy: "code", maxChars: 130 })).toEqual([
      "import os",
      "# Reads the port.",
      "try:",
    ]);
  });

  it("does not cut inside a block comment at the margin", () => {
    const source = `/*\nCopyright\nline\n*/\nint main()\n{\n  return 0;\n}\n`;

    expect(chunk(source, { strategy: "code", maxChars: 60 })).toHaveLength(1);
  });
});

describe("chunk with the markdown strategy", () => {
  const GUIDE = `# Guide

Intro.

## Install

Run it.

\`\`\`sh
# not a heading
npm install
\`\`\`

## Use

### From code

Call it.
`;

  it("cuts at headings and names the ones each chunk is under", () => {
    expect(chunk(GUIDE, { strategy: "markdown" }).map(({ headings }) => headings)).toEqual([
      ["Guide"],
      ["Guide", "Install"],
      ["Guide", "Use", "From code"],
    ]);
  });

  it("does not take a comment in a code block for a heading", () => {
    const install = chunk(GUIDE, { strategy: "markdown" })[1];

    expect(install?.text).toContain("# not a heading\nnpm install");
  });
});

describe("chunk", () => {
  const PROSE = `${"One short sentence. ".repeat(8)}\n\n${"Another paragraph here. ".repeat(8)}`;

  it("prefers a paragraph to a sentence", () => {
    const [first] = chunk(PROSE, { maxChars: 200 });

    expect(first?.text).toBe("One short sentence. ".repeat(8).trimEnd());
  });

  it.each([
    "recursive",
    "markdown",
    "code",
  ] as const)("loses no word and passes no limit with %s", (strategy) => {
    for (const document of [PROSE, TYPESCRIPT, PYTHON, "x".repeat(95), "😀".repeat(40)]) {
      const chunks = chunk(document, { strategy, maxChars: 30 });

      expect(
        chunks
          .map(({ text }) => text)
          .join("")
          .replace(/\s/g, ""),
      ).toBe(document.replace(/\s/g, ""));
      expect(Math.max(...chunks.map(({ text }) => text.length))).toBeLessThanOrEqual(30);
      for (const { text, start, end } of chunks) expect(document.slice(start, end)).toBe(text);
    }
  });

  it("does not part a character made of two code units", () => {
    for (const { text } of chunk("😀".repeat(40), { maxChars: 7 })) {
      expect(text).toMatch(/^(?:😀)+$/u);
    }
  });

  it("repeats the end of the chunk before, from a word, inside the limit", () => {
    const chunks = chunk(PROSE, { maxChars: 60, overlap: 20 });

    expect(chunks[1]?.start).toBeLessThan(chunks[0]?.end as number);
    expect(PROSE[(chunks[1]?.start as number) - 1]).toBe(" ");
    expect(Math.max(...chunks.map(({ text }) => text.length))).toBeLessThanOrEqual(60);
  });

  it("gives nothing for white space", () => {
    expect(chunk(" \n\n ")).toEqual([]);
  });

  it.each([
    { maxChars: 0 },
    { maxChars: 10, overlap: 10 },
    { overlap: -1 },
  ])("refuses %j", (options) => {
    expect(() => chunk("text", options)).toThrow("maxChars must be a positive integer");
  });
});
