import { findV2Blocks, type V2Block } from "../format/v2.ts";
import { scanMarkdownLines, type LineContext } from "../markdown/lineContext.ts";
import type { BlockEdit } from "./edits.ts";

const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])[ \t]/;
const HEADING = /^#{1,6}(?:[ \t]|$)/;
const CLOSE_LINE = /^<!-- \/vml -->[ \t]*$/;

/**
 * The lines a block may be moved in front of: the first line of each top-level Markdown block (after
 * a blank line, a heading or another layout block), plus the end of the note. Code, math, comments,
 * frontmatter, indented lines and the inside of lists and of layout blocks are never split.
 */
export function blockGaps(
  lines: readonly string[],
  contexts: readonly LineContext[] = scanMarkdownLines(lines, true),
  blocks: readonly V2Block[] = findV2Blocks(lines, contexts),
): number[] {
  const inside = insideBlocks(blocks);
  const gaps: number[] = [];
  for (let line = 0; line < lines.length; line += 1) {
    if (startsBlock(lines, contexts, inside, line)) {
      gaps.push(line);
    }
  }
  // EOF is not outside an unterminated fence, equation, frontmatter or comment.
  if (endIsText(lines, contexts)) {
    gaps.push(lines.length);
  }
  return gaps;
}

/**
 * The lines a block may be moved in front of by dragging: those of blockGaps, and the blank lines
 * of a run of them between two top-level blocks but its first. A layout dropped beside such a run
 * goes there, right where it shows, instead of staying far above with as many lines of skip:
 * then its anchor is drawn whenever it is (wrapGuard.ts needs no stand-in). One blank line between
 * blocks adds nothing: the block in front of the next one shows as high.
 */
export function moveGaps(
  lines: readonly string[],
  contexts: readonly LineContext[] = scanMarkdownLines(lines, true),
  blocks: readonly V2Block[] = findV2Blocks(lines, contexts),
): number[] {
  const gaps = blockGaps(lines, contexts, blocks);
  const inside = insideBlocks(blocks);
  const blank = (line: number): boolean => stripCarriageReturn(lines[line] ?? "").trim() === ""
    && contexts[line] === "text" && !inside.has(line);
  const extra: number[] = [];
  for (let line = 1; line < lines.length; line += 1) {
    if (!blank(line) || !blank(line - 1)) {
      continue;
    }
    let next = line + 1;
    while (next < lines.length && blank(next)) {
      next += 1;
    }
    if (next === lines.length ? endIsText(lines, contexts) : startsBlock(lines, contexts, inside, next)) {
      extra.push(line);
    }
  }
  return [...gaps, ...extra].sort((a, b) => a - b);
}

/**
 * Plans inserting `inserted` in front of `line` (or at EOF when `line >= lines.length`), with a
 * blank line before it and, unless `glued`, a blank line after it. Anchored to the target line and
 * the line above it when present so single common lines still resolve uniquely.
 */
export function planGapInsertion(
  lines: readonly string[],
  line: number,
  inserted: readonly string[],
  glued: boolean,
  overrideTarget?: string,
): BlockEdit {
  const last = lines.length - 1;
  if (line > last) {
    const end = stripCarriageReturn(lines[last] ?? "");
    // The note ends with a line break: the block goes before it, and the line break stays last.
    if (end.trim() === "" && last > 0) {
      const before = stripCarriageReturn(lines[last - 1] ?? "");
      const head = before.trim() === "" ? [] : [""];
      return { anchorLine: last - 1, anchorLines: [before, end], start: 1, end: 1, replacement: [...head, ...inserted, ""] };
    }
    return { anchorLine: last, anchorLines: [end], start: 0, end: 0, replacement: [end, ...(end.trim() === "" ? [] : [""]), ...inserted] };
  }

  // The anchor validates the target line exactly as written; only the replacement carries an override.
  const written = stripCarriageReturn(lines[line] ?? "");
  const target = overrideTarget ?? written;
  const tail = glued ? [target] : ["", target];
  if (line === 0) {
    return { anchorLine: 0, anchorLines: [written], start: 0, end: 0, replacement: [...inserted, ...tail] };
  }
  // Anchored to the line above as well: a single line of text is often not unique.
  const previous = stripCarriageReturn(lines[line - 1] ?? "");
  const head = previous.trim() === "" ? [] : [""];
  return { anchorLine: line - 1, anchorLines: [previous, written], textOffset: 1, start: 1, end: 1, replacement: [...head, ...inserted, ...tail] };
}

function insideBlocks(blocks: readonly V2Block[]): Set<number> {
  const inside = new Set<number>();
  for (const block of blocks) {
    for (let line = block.openLine + 1; line <= block.closeLine; line += 1) {
      inside.add(line);
    }
  }
  return inside;
}

/** Whether `line` starts a top-level Markdown block, which a moved block may go in front of. */
function startsBlock(lines: readonly string[], contexts: readonly LineContext[], inside: ReadonlySet<number>, line: number): boolean {
  const text = stripCarriageReturn(lines[line] ?? "");
  if (text.trim() === "" || contexts[line] !== "text" || /^[ \t]/.test(text) || inside.has(line)) {
    return false;
  }
  if (line > 0 && !followsBlockEnd(lines, contexts, line)) {
    return false;
  }
  return !(LIST_ITEM.test(text) && continuesList(lines, line));
}

function endIsText(lines: readonly string[], contexts: readonly LineContext[]): boolean {
  return (contexts[lines.length] ?? scanMarkdownLines(lines, true).at(-1)) === "text";
}

function followsBlockEnd(lines: readonly string[], contexts: readonly LineContext[], line: number): boolean {
  // Frontmatter, a code fence, math or a comment just ended.
  if (contexts[line - 1] !== "text") {
    return true;
  }
  const previous = stripCarriageReturn(lines[line - 1] ?? "");
  return previous.trim() === "" || HEADING.test(previous) || CLOSE_LINE.test(previous);
}

/** A list item after blank lines still belongs to the list above it, if there is one. */
function continuesList(lines: readonly string[], line: number): boolean {
  for (let previous = line - 1; previous >= 0; previous -= 1) {
    const text = stripCarriageReturn(lines[previous] ?? "");
    if (text.trim() !== "") {
      return LIST_ITEM.test(text) || /^[ \t]/.test(text);
    }
  }
  return false;
}

function stripCarriageReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
