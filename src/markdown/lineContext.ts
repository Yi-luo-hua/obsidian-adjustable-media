/**
 * Classifies every line of a Markdown document in a single pass.
 *
 * Layout blocks and auto-conversion may only touch "text" lines. When a
 * construct is ambiguous, the scanner leans toward a non-text context:
 * missing a layout block is harmless, rewriting a code sample is not.
 */

export type LineContext = "text" | "code" | "frontmatter" | "math" | "comment";

interface FenceLine {
  quoteDepth: number;
  indent: number;
  /** The fence follows a list marker on the same line, e.g. "- ```js". */
  listMarker: boolean;
  marker: "`" | "~";
  length: number;
  info: string;
}

type ScanState =
  | { kind: "text" }
  | { kind: "frontmatter" }
  | { kind: "code"; fence: FenceLine }
  | { kind: "math" }
  | { kind: "html-comment" }
  | { kind: "obsidian-comment" };

const TEXT: ScanState = { kind: "text" };
// Optional blockquote markers, then indentation that may include a list marker ("- ", "1. "),
// then the fence run and its info string.
const FENCE_PATTERN = /^((?:[ \t]*>)*)([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)(`{3,}|~{3,})(.*)$/;
const INLINE_CODE_PATTERN = /(`+)[\s\S]*?\1/g;
const THEMATIC_BREAK = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const ATX_HEADING = /^#{1,6}(?:[ \t]|$)/;
const LIST_ITEM = /^([ \t]*)([-*+]|(\d{1,9})[.)])([ \t]+|$)(.*)$/;

export function scanMarkdownLines(lines: readonly string[], includeEnd = false): LineContext[] {
  const contexts: LineContext[] = [];
  let state: ScanState = hasFrontmatter(lines) ? { kind: "frontmatter" } : TEXT;

  lines.forEach((rawLine, index) => {
    const [context, nextState] = classifyLine(stripCarriageReturn(rawLine), index, state);
    contexts.push(context);
    state = nextState;
  });

  if (includeEnd) contexts.push(classifyLine("vml insertion boundary", lines.length, state)[0]);
  return contexts;
}

/**
 * Each line's context, as `scanMarkdownLines` finds it, and which lines open a construct that is not
 * the note's text: fenced code, math, a comment, frontmatter. One construct can start right where
 * another ends, on the next line.
 */
export function scanMarkdownConstructs(lines: readonly string[]): { contexts: LineContext[]; opens: boolean[] } {
  const contexts: LineContext[] = [];
  const opens: boolean[] = [];
  let state: ScanState = hasFrontmatter(lines) ? { kind: "frontmatter" } : TEXT;

  lines.forEach((rawLine, index) => {
    const [context, nextState] = classifyLine(stripCarriageReturn(rawLine), index, state);
    contexts.push(context);
    opens.push(context !== "text" && (state.kind === "text" || (index === 0 && state.kind === "frontmatter")));
    state = nextState;
  });
  return { contexts, opens };
}

export interface FencedCodeBlock {
  from: number;
  to: number;
  language: string;
}

/** Complete top-level fences, using the same context and closing rules as the layout scanner. */
export function fencedCodeBlocks(lines: readonly string[]): FencedCodeBlock[] {
  return scanMarkdownContainers(lines).fences;
}

/** Shared top-level ownership for media; lazy continuations stay in their container. */
export function scanMarkdownContainers(lines: readonly string[]): {
  fences: FencedCodeBlock[];
  unclosedFenceFrom: number | undefined;
  topLevel: boolean[];
} {
  const blocks: FencedCodeBlock[] = [];
  const topLevel: boolean[] = [];
  let state: ScanState = hasFrontmatter(lines) ? { kind: "frontmatter" } : TEXT;
  let opening: { from: number; language: string } | null = null;
  // The outer item's content column covers nested items too. Lazy paragraphs keep that container;
  // a dedented fence or another block ends it, while blank lines alone do not.
  let listIndent = 0;
  let afterBlank = true;
  let paragraph = false;
  let quoteParagraph = false;
  for (const [index, line] of lines.entries()) {
    const text = stripCarriageReturn(line);
    const [, next] = classifyLine(text, index, state);
    const quote = /^[ \t]*>/.test(text);
    if (state.kind === "text") {
      const trimmed = text.trimStart();
      if (trimmed.trim() === "") {
        afterBlank = true;
        paragraph = false;
        quoteParagraph = false;
      } else {
        const indent = measureIndent(/^[ \t]*/.exec(text)?.[0] ?? "");
        const rule = THEMATIC_BREAK.test(trimmed);
        const item = rule ? null : LIST_ITEM.exec(text);
        const heading = ATX_HEADING.test(trimmed);
        const own = next.kind !== "text" || rule || heading || quote;
        // Native Markdown keeps a comment/math continuation in the preceding list paragraph.
        const lazy = paragraph && !afterBlank && !item && (!own || next.kind === "html-comment" || next.kind === "math");
        if (!lazy && indent < listIndent) listIndent = 0;
        if (item && listIndent === 0 && (afterBlank || !paragraph || !item[3] || item[3] === "1")) {
          const spaces = measureIndent(item[4] ?? "");
          listIndent = indent + (item[2]?.length ?? 0) + (spaces > 4 || !item[5] ? 1 : spaces);
        }
        afterBlank = false;
        paragraph = next.kind === "text" && !own;
        if (quote) quoteParagraph = true;
        else if (quoteParagraph) {
          // Obsidian also ends a quote before an unprefixed Setext heading or HTML comment.
          const setext = /^(?:=+|-+)$/.test(stripCarriageReturn(lines[index + 1] ?? ""));
          const startsItem = item?.[5]?.trim() && (!item[3] || item[3] === "1");
          quoteParagraph = !own && !setext && !startsItem && !trimmed.startsWith("<!--");
        }
      }
    }
    topLevel.push(state.kind === "text" && listIndent === 0 && !quote && !quoteParagraph);
    if (state.kind === "text" && next.kind === "code") {
      const fence = next.fence;
      opening = fence.quoteDepth === 0 && !fence.listMarker && fence.indent <= 3 && (listIndent === 0 || fence.indent < listIndent)
        ? { from: index, language: fence.info.trim().toLowerCase() } : null;
    } else if (state.kind === "code" && next.kind === "text" && opening) {
      blocks.push({ ...opening, to: index });
      opening = null;
    }
    state = next;
  }
  return { fences: blocks, unclosedFenceFrom: opening?.from, topLevel };
}

function classifyLine(line: string, index: number, state: ScanState): [LineContext, ScanState] {
  switch (state.kind) {
    case "frontmatter":
      return ["frontmatter", index > 0 && line.trimEnd() === "---" ? TEXT : state];
    case "code":
      return ["code", isClosingFence(line, state.fence) ? TEXT : state];
    case "math":
      return ["math", line.trimEnd().endsWith("$$") ? TEXT : state];
    case "html-comment": {
      const close = line.indexOf("-->");
      if (close < 0) {
        return ["comment", state];
      }
      return ["comment", opensHtmlComment(line.slice(close + 3)) ? state : TEXT];
    }
    case "obsidian-comment":
      return ["comment", countOccurrences(withoutInlineCode(line), "%%") % 2 === 1 ? TEXT : state];
    case "text":
      return classifyTextLine(line);
  }
}

function classifyTextLine(line: string): [LineContext, ScanState] {
  const fence = readFenceLine(line);
  // A backtick run followed by more backticks on the same line is inline code, not a fence.
  if (fence && !(fence.marker === "`" && fence.info.includes("`"))) {
    return ["code", { kind: "code", fence }];
  }

  const trimmed = line.trim();
  if (trimmed.startsWith("$$")) {
    return ["math", trimmed.slice(2).includes("$$") ? TEXT : { kind: "math" }];
  }

  const visible = withoutInlineCode(line);
  if (opensHtmlComment(visible)) {
    return ["comment", { kind: "html-comment" }];
  }
  if (countOccurrences(visible, "%%") % 2 === 1) {
    // Only a line that starts with %% opens a multi-line comment. An unmatched %% elsewhere
    // (e.g. in a heading) stays on its own line, as Obsidian renders it; toggling on it would
    // flip every comment after it inside out.
    return ["comment", visible.trimStart().startsWith("%%") ? { kind: "obsidian-comment" } : TEXT];
  }

  return ["text", TEXT];
}

function readFenceLine(line: string): FenceLine | null {
  const match = FENCE_PATTERN.exec(line);
  if (!match) {
    return null;
  }

  const run = match[3] ?? "";
  return {
    quoteDepth: countOccurrences(match[1] ?? "", ">"),
    indent: measureIndent(match[2] ?? ""),
    listMarker: (match[2] ?? "").trim() !== "",
    marker: run.startsWith("~") ? "~" : "`",
    length: run.length,
    info: match[4] ?? "",
  };
}

function isClosingFence(line: string, opening: FenceLine): boolean {
  const fence = readFenceLine(line);
  return fence !== null
    && !fence.listMarker
    && fence.marker === opening.marker
    && fence.length >= opening.length
    && fence.info.trim() === ""
    && fence.quoteDepth === opening.quoteDepth
    && fence.indent <= Math.max(3, opening.indent);
}

/** Reopens a clipped fence without copying any unselected code or enclosing list item text. */
export function resumeCodeFence(
  openingLine: string,
  selectedLines: readonly { line: string; from: number; to: number }[],
): { opener: string; lines: string[] } | null {
  const fence = readFenceLine(openingLine);
  if (!fence) return null;

  let length = fence.length;
  let closed = false;
  const lines: string[] = [];
  for (const { line, from, to } of selectedLines) {
    if (isClosingFence(line, fence)) {
      closed = true;
      break;
    }
    let quoteEnd = 0;
    for (let depth = 0; depth < fence.quoteDepth; depth++) {
      const marker = /^[ \t]*>/.exec(line.slice(quoteEnd));
      if (!marker) break;
      quoteEnd += marker[0].length;
    }
    let offset = quoteEnd;
    while (offset < line.length && (line[offset] === " " || line[offset] === "\t")
      && measureIndent(line.slice(quoteEnd, offset + 1)) <= fence.indent) {
      offset++;
    }
    const body = line.slice(Math.max(from, offset), to);
    // Dedenting an excerpt can expose an otherwise literal fence. Keep it inside our wrapper.
    const literal = readFenceLine(body);
    if (literal?.marker === fence.marker && literal.info.trim() === "") {
      length = Math.max(length, literal.length + 1);
    }
    lines.push(body);
  }
  const marker = fence.marker.repeat(length);
  if (closed) lines.push(marker);
  return { opener: marker + fence.info, lines };
}

function hasFrontmatter(lines: readonly string[]): boolean {
  if (stripCarriageReturn(lines[0] ?? "").trimEnd() !== "---") {
    return false;
  }

  return lines.some((line, index) => index > 0 && stripCarriageReturn(line).trimEnd() === "---");
}

function opensHtmlComment(text: string): boolean {
  let searchFrom = 0;
  for (;;) {
    const open = text.indexOf("<!--", searchFrom);
    if (open < 0) {
      return false;
    }

    const close = text.indexOf("-->", open + 4);
    if (close < 0) {
      return true;
    }
    searchFrom = close + 3;
  }
}

function withoutInlineCode(line: string): string {
  return line.replace(INLINE_CODE_PATTERN, "");
}

function measureIndent(whitespace: string): number {
  let width = 0;
  for (const char of whitespace) {
    width += char === "\t" ? 4 : 1;
  }
  return width;
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function stripCarriageReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
