/**
 * Splits text that arrives in pieces into lines, for the `onStdoutLine` of
 * `SandboxBackend.executeStreaming`. A line is handed over without its `\n` or `\r\n`, empty lines
 * are kept, and `end` hands over a last line that had no newline.
 */
export class LineSplitter {
  private pending = "";

  constructor(private readonly onLine: (line: string) => void) {}

  push(text: string): void {
    const parts = (this.pending + text).split("\n");
    this.pending = parts.pop() ?? "";
    for (const part of parts) this.onLine(part.endsWith("\r") ? part.slice(0, -1) : part);
  }

  end(): void {
    if (this.pending !== "") this.onLine(this.pending);
    this.pending = "";
  }
}
